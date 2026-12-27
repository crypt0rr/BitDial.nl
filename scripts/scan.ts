import { readFileSync, writeFileSync } from "node:fs";
import { readCatalog } from "./catalog.ts";
import { historySchema, scan } from "./monitor.ts";

const history = historySchema.parse(JSON.parse(readFileSync("history.json", "utf8")));
const results = await scan(
  readCatalog().map((e) => e.stream),
  history,
);
writeFileSync("results.json", JSON.stringify(results));
