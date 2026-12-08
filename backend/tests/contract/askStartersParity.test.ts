import { readFileSync } from "fs";
import { join } from "path";
import { describe, expect, it } from "vitest";
import { STATIC_STARTERS } from "../../src/services/aiStarters.service";

/**
 * The fixed Ask FinSight starters exist three times: the backend fills short
 * lists with them, and web and mobile show them offline or before the
 * data-picked ones arrive. Read as source text, not imported, because the
 * client copies live inside React components.
 */
const root = join(__dirname, "..", "..", "..");
const clients = {
  web: readFileSync(join(root, "web/src/components/aiChat/ChatMessages.tsx"), "utf8"),
  mobile: readFileSync(join(root, "mobile/src/components/AskFinSight.tsx"), "utf8"),
};

describe("fixed Ask FinSight starters", () => {
  for (const [client, source] of Object.entries(clients)) {
    it(`match the backend's in ${client}`, () => {
      for (const [module, starters] of Object.entries(STATIC_STARTERS)) {
        for (const text of starters) expect(source, `${module}: ${text}`).toContain(JSON.stringify(text));
      }
    });
  }
});
