import { readFileSync, writeFileSync } from "node:fs";
import { readCatalog } from "./catalog.ts";
import { historySchema, scan, scanSchema } from "./monitor.ts";

const history = historySchema.parse(JSON.parse(readFileSync("history.json", "utf8")));
const observedAt = Date.now();
const results = await scan(
  readCatalog().map((e) => e.stream),
  history,
);
writeFileSync(
  "results.json",
  JSON.stringify(scanSchema.parse({ run: process.env.GITHUB_RUN_ID, observedAt, results })),
);
