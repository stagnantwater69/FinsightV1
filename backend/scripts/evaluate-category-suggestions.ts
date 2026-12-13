import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, rmdirSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { backendTestCommand } from "./migrate-workflow/installedCli";

const args = process.argv.slice(2);
if (args.includes("--help")) {
  console.log(`Usage: npm run evaluate:category-suggestions -- [--fixtures path/to/fixture.json]

Omit --fixtures for the built-in synthetic cases. Use
tests/fixtures/category-suggestions.synthetic.json as the input format.
For real evaluation use an anonymized owner-reviewed copy outside the repo
and set its provenance to "anonymized-owner-reviewed". Use opaque profile IDs,
number expenses by owner review order within each profile, and leave seed rows
with "evaluate": false. Listed rules must predate every row in the profile.

Only aggregate results and missed record numbers are printed. The evaluation
has no database or network access and the model always abstains. Run it with
the same input on two revisions to compare their categorization policies.`);
} else if (args.length > 0 && (args.length !== 2 || args[0] !== "--fixtures" || !args[1])) {
  console.error("Expected --fixtures followed by a fixture path, or --help.");
  process.exitCode = 1;
} else {
  const [command, testArgs] = backendTestCommand();
  const fixturePath = args[1] ? path.resolve(process.env.INIT_CWD ?? process.cwd(), args[1]) : undefined;
  const scratch = mkdtempSync(path.join(tmpdir(), "finsight-category-eval-"));
  const reportPath = path.join(scratch, "report.json");
  try {
    const result = spawnSync(command, [...testArgs, "--project", "unit", "tests/unit/categorySuggestionEvaluation.test.ts"], {
      cwd: path.resolve(__dirname, ".."),
      env: {
        ...process.env,
        ...(fixturePath ? { FINSIGHT_CATEGORY_EVAL_FIXTURES: fixturePath } : {}),
        FINSIGHT_CATEGORY_EVAL_REPORT: reportPath,
      },
      stdio: "inherit",
    });
    if (result.error) console.error(result.error.message);
    if (result.status === 0) process.stdout.write(readFileSync(reportPath, "utf8"));
    process.exitCode = result.status ?? 1;
  } finally {
    rmSync(reportPath, { force: true });
    rmdirSync(scratch);
  }
}
