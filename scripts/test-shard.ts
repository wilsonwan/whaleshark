import { readFileSync } from "node:fs";
import {
  assignShards,
  defaultDurationsPath,
  discoverTestFiles,
  filesInArea,
  loadDurations,
  parseShardSpec,
  serverShards,
  shardTotals,
  updateDurationsFromLog,
} from "./test-shards.ts";

function usage(): never {
  console.error(
    [
      "Usage:",
      "  node scripts/test-shard.ts <index>/<count>",
      "  node scripts/test-shard.ts update [log-file ...]",
    ].join("\n"),
  );
  process.exit(2);
}

const [command, ...rest] = process.argv.slice(2);
if (!command) usage();

if (command === "update") {
  let tablePath = defaultDurationsPath;
  const inputs: string[] = [];
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!;
    if (arg === "--out") {
      const next = rest[++i];
      if (!next) usage();
      tablePath = next;
    } else {
      inputs.push(arg);
    }
  }
  const text =
    inputs.length === 0 || (inputs.length === 1 && inputs[0] === "-")
      ? readFileSync(0, "utf8")
      : inputs.map((file) => readFileSync(file, "utf8")).join("\n");
  const table = updateDurationsFromLog(text, tablePath);
  const shards = assignShards(filesInArea(discoverTestFiles(), "server"), table, serverShards);
  const totals = shardTotals(shards, table).map((ms) => `${(ms / 1000).toFixed(1)}s`);
  console.log(
    `Wrote ${Object.keys(table).length} file durations to ${tablePath} (${serverShards} server shards: ${totals.join(" / ")}).`,
  );
} else {
  const spec = command === "shard" ? rest[0] : command;
  if (!spec) usage();
  const { index, count } = parseShardSpec(spec);
  const shards = assignShards(discoverTestFiles(), loadDurations(), count);
  for (const file of shards[index - 1] ?? []) {
    console.log(file);
  }
}
