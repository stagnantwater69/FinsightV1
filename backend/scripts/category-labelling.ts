/**
 * Labels real confirmed expense lines so category suggestions can be scored on
 * real data instead of synthetic sets. Everything stays on this machine, in
 * ~/.finsight-labels, never in the repo.
 *
 *   npm run labels:export       read confirmed lines from the database (read-only;
 *                               goes through dev-database.ts for the TLS relay)
 *   npm run labels -- serve     label them at http://127.0.0.1:4790
 *   npm run labels -- fixture   write fixture.json, then:
 *   FINSIGHT_CATEGORY_EVAL_FIXTURES=~/.finsight-labels/fixture.json npm run evaluate:category-suggestions
 *
 * A line is a receipt item from a confirmed scan, or a typed or CSV expense,
 * whose owner filed it under a real category (not Uncategorized). The page
 * shows the line, the business type and the owner's category; the labeller
 * says whether that category is right. Vendors are kept in the file because
 * the suggestion service matches on them, but the page does not show them.
 * Owner rules are left out: a rule made after a line would leak the answer.
 */
import { createServer } from "node:http";
import { mkdirSync, readFileSync, renameSync, writeFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import path from "node:path";

const DIR = path.join(homedir(), ".finsight-labels");
const LINES = path.join(DIR, "lines.json");
const LABELS = path.join(DIR, "labels.json");
const FIXTURE = path.join(DIR, "fixture.json");
const PORT = 4790;

export interface ExportedLine {
  /** Stable across exports, so labels survive a re-export: "item:<id>" or "expense:<id>". */
  key: string;
  profileId: number;
  source: "receipt" | "typed" | "csv";
  description: string;
  vendor: string | null;
  categoryId: number;
  at: string;
}

export interface ExportedProfile {
  id: number;
  businessType: string;
  categories: { id: number; name: string; description: string | null }[];
}

export interface LinesFile {
  exportedAt: string;
  profiles: ExportedProfile[];
  lines: ExportedLine[];
  /** The keys the page asks about, already shuffled: see pickForLabelling. */
  queue: string[];
}

export type Label =
  | { verdict: "owner" | "unsure" | "skip" }
  | { verdict: "other"; categoryId: number };

export type LabelsFile = Record<string, Label>;

const UNCATEGORISED = /^uncategori[sz]ed$/i;
/** CSV imports run to thousands of rows per business; this many distinct ones each is plenty to label. */
const CSV_PER_PROFILE = 40;

const normalise = (text: string) => text.toLowerCase().replace(/\s+/g, " ").trim();

/** FNV-1a: a fixed, repeatable shuffle, so a re-export asks in the same order. */
function hash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193) >>> 0;
  return h;
}

/**
 * Every receipt and typed line, plus up to CSV_PER_PROFILE distinct CSV rows
 * per business, shuffled so that stopping after any number of labels still
 * leaves a mix of businesses and sources.
 */
export function pickForLabelling(lines: ExportedLine[]): string[] {
  const picked: string[] = [];
  const csvSeen = new Set<string>();
  const csvByProfile = new Map<number, string[]>();
  for (const line of lines) {
    if (line.source !== "csv") { picked.push(line.key); continue; }
    const distinct = `${line.profileId}|${normalise(line.description)}|${line.categoryId}`;
    if (csvSeen.has(distinct)) continue;
    csvSeen.add(distinct);
    csvByProfile.set(line.profileId, [...(csvByProfile.get(line.profileId) ?? []), line.key]);
  }
  for (const keys of csvByProfile.values()) {
    picked.push(...keys.sort((a, b) => hash(a) - hash(b)).slice(0, CSV_PER_PROFILE));
  }
  return picked.sort((a, b) => hash(a) - hash(b));
}

function writeJson(file: string, value: unknown) {
  mkdirSync(DIR, { recursive: true });
  const tmp = `${file}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  renameSync(tmp, file);
}

function readJson<T>(file: string, fallback?: T): T {
  if (!existsSync(file)) {
    if (fallback !== undefined) return fallback;
    throw new Error(`${file} not found. Run "npm run labels:export" first.`);
  }
  return JSON.parse(readFileSync(file, "utf8")) as T;
}

async function exportLines() {
  const { prisma } = await import("../src/config/prisma");
  try {
    const items = await prisma.receiptScanItem.findMany({
      where: {
        categoryId: { not: null },
        receiptScan: { confirmationStatus: "Confirmed", businessProfileId: { not: null } },
      },
      select: {
        id: true,
        name: true,
        categoryId: true,
        lineNumber: true,
        category: { select: { name: true } },
        receiptScan: { select: { businessProfileId: true, extractedVendor: true, lastActivityAt: true } },
      },
    });
    const expenses = await prisma.expenseRecord.findMany({
      where: { source: { in: ["MANUAL_ENTRY", "CSV_UPLOAD"] } },
      select: {
        id: true, description: true, vendor: true, categoryId: true, source: true, createdAt: true, businessProfileId: true,
        category: { select: { name: true } },
      },
    });

    const lines: ExportedLine[] = [
      ...items
        .filter((item) => !UNCATEGORISED.test(item.category!.name.trim()))
        .map((item) => ({
          key: `item:${item.id}`,
          profileId: item.receiptScan.businessProfileId!,
          source: "receipt" as const,
          description: item.name.trim(),
          vendor: item.receiptScan.extractedVendor?.trim() || null,
          categoryId: item.categoryId!,
          // Items of one receipt share a time; the line number keeps their printed order.
          at: new Date(item.receiptScan.lastActivityAt.getTime() + item.lineNumber).toISOString(),
        })),
      ...expenses
        .filter((row) => !UNCATEGORISED.test(row.category.name.trim()))
        .map((row) => ({
          key: `expense:${row.id}`,
          profileId: row.businessProfileId,
          source: row.source === "CSV_UPLOAD" ? ("csv" as const) : ("typed" as const),
          description: row.description.trim(),
          vendor: row.vendor?.trim() || null,
          categoryId: row.categoryId,
          at: row.createdAt.toISOString(),
        })),
    ].filter((line) => line.description.length > 0)
      .sort((a, b) => a.profileId - b.profileId || a.at.localeCompare(b.at) || a.key.localeCompare(b.key));

    const profileIds = [...new Set(lines.map((line) => line.profileId))];
    const profiles = await prisma.businessProfile.findMany({
      where: { id: { in: profileIds } },
      select: { id: true, type: true, categories: { select: { id: true, name: true, description: true }, orderBy: { name: "asc" } } },
      orderBy: { id: "asc" },
    });

    const file: LinesFile = {
      exportedAt: new Date().toISOString(),
      profiles: profiles.map((p) => ({
        id: p.id,
        businessType: p.type.trim() || "Other",
        categories: p.categories.filter((c) => !UNCATEGORISED.test(c.name.trim())),
      })),
      lines,
      queue: pickForLabelling(lines),
    };
    writeJson(LINES, file);
    const labels = readJson<LabelsFile>(LABELS, {});
    const kept = lines.filter((line) => labels[line.key]).length;
    console.log(`Exported ${lines.length} lines from ${profiles.length} business profiles to ${LINES}`);
    console.log(`${file.queue.length} are queued for labelling; ${kept} lines already have a label.`);
  } finally {
    await prisma.$disconnect();
  }
}

/** The input format of tests/unit/categorySuggestionEvaluation.test.ts, with every database id replaced. */
export function buildFixture(data: LinesFile, labels: LabelsFile) {
  let nextCategory = 1;
  const profiles = [];
  for (const profile of data.profiles) {
    const categoryIds = new Map(profile.categories.map((c) => [c.id, nextCategory++]));
    let sequence = 0;
    const expenses = [];
    const seen = new Set<string>();
    for (const line of data.lines) {
      if (line.profileId !== profile.id) continue;
      const label = labels[line.key];
      if (label?.verdict === "skip") continue;
      const expected = label?.verdict === "other" ? label.categoryId : line.categoryId;
      const categoryId = categoryIds.get(expected);
      // The owner's category was deleted or renamed to Uncategorized since; nothing to score against.
      if (categoryId === undefined) continue;
      const text = normalise(line.description);
      expenses.push({
        sequence: ++sequence,
        description: line.description.slice(0, 255),
        ...(line.vendor ? { vendor: line.vendor.slice(0, 150) } : {}),
        categoryId,
        // A description this business already filed is the easy case; report it apart from new ones.
        cohort: seen.has(text) ? ("repeat" as const) : ("new-purchase" as const),
        // Unlabelled and unsure lines stay as history the service may learn from, but are not scored.
        evaluate: label?.verdict === "owner" || label?.verdict === "other",
      });
      seen.add(text);
    }
    if (expenses.length === 0) continue;
    profiles.push({
      id: profiles.length + 1,
      businessType: profile.businessType.slice(0, 100),
      categories: profile.categories.map((c) => ({
        id: categoryIds.get(c.id)!,
        name: c.name.slice(0, 100),
        ...(c.description ? { description: c.description.slice(0, 255) } : {}),
      })),
      expenses,
    });
  }
  return { provenance: "anonymized-owner-reviewed" as const, profiles };
}

function writeFixture() {
  const fixture = buildFixture(readJson<LinesFile>(LINES), readJson<LabelsFile>(LABELS, {}));
  const scored = fixture.profiles.reduce((n, p) => n + p.expenses.filter((e) => e.evaluate).length, 0);
  if (scored === 0) throw new Error("No labelled lines yet. Label some with \"npm run labels -- serve\" first.");
  writeJson(FIXTURE, fixture);
  console.log(`Wrote ${FIXTURE}: ${scored} labelled lines to score across ${fixture.profiles.length} profiles.`);
  console.log(`Next: set FINSIGHT_CATEGORY_EVAL_FIXTURES=${FIXTURE} and run npm run evaluate:category-suggestions`);
}

function isLabel(value: unknown): value is Label {
  if (typeof value !== "object" || value === null) return false;
  const { verdict, categoryId } = value as { verdict?: unknown; categoryId?: unknown };
  if (verdict === "other") return Number.isInteger(categoryId);
  return verdict === "owner" || verdict === "unsure" || verdict === "skip";
}

function serve() {
  const page = readFileSync(path.join(__dirname, "category-labelling.html"), "utf8");
  readJson<LinesFile>(LINES); // fail early with the export hint
  const server = createServer((req, res) => {
    const send = (status: number, body: string, type = "application/json") => {
      res.writeHead(status, { "content-type": `${type}; charset=utf-8`, "cache-control": "no-store" });
      res.end(body);
    };
    if (req.method === "GET" && req.url === "/") return send(200, page, "text/html");
    if (req.method === "GET" && req.url === "/data") {
      const data = readJson<LinesFile>(LINES);
      return send(200, JSON.stringify({
        profiles: data.profiles,
        lines: data.lines.map(({ vendor: _v, ...line }) => line),
        queue: data.queue,
        labels: readJson<LabelsFile>(LABELS, {}),
      }));
    }
    if (req.method === "POST" && req.url === "/label") {
      let body = "";
      req.on("data", (chunk: Buffer) => { body += chunk.toString("utf8"); if (body.length > 10_000) req.destroy(); });
      req.on("end", () => {
        try {
          const { key, label } = JSON.parse(body) as { key?: unknown; label?: unknown };
          const known = new Set(readJson<LinesFile>(LINES).lines.map((line) => line.key));
          if (typeof key !== "string" || !known.has(key) || (label !== null && !isLabel(label))) return send(400, '{"error":"bad label"}');
          const labels = readJson<LabelsFile>(LABELS, {});
          if (label === null) delete labels[key];
          else labels[key] = label;
          writeJson(LABELS, labels);
          return send(200, '{"ok":true}');
        } catch {
          return send(400, '{"error":"bad json"}');
        }
      });
      return;
    }
    send(404, '{"error":"not found"}');
  });
  // Loopback only: the page holds real owner data.
  server.listen(PORT, "127.0.0.1", () => console.log(`Labelling page: http://127.0.0.1:${PORT}  (Ctrl+C to stop)`));
}

const command = process.argv[2];
if (require.main === module) {
  if (command === "export") exportLines().catch((error) => { console.error(error); process.exitCode = 1; });
  else if (command === "serve") serve();
  else if (command === "fixture") writeFixture();
  else {
    console.error("Usage: npm run labels:export, or npm run labels -- serve | fixture");
    process.exitCode = 1;
  }
}
