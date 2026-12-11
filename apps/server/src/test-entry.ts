import { runCli } from "./cli.ts";
import { testMigrationLists } from "./test-migrations.ts";

// The entry tests start when they need migrations other than the real list. Its first argument
// names one of the test lists; the rest is a server command, as for the production entry.
const [list, ...args] = process.argv.slice(2);
const migrations = list === undefined ? undefined : testMigrationLists[list];
if (migrations === undefined) {
  process.stderr.write(
    `Name one of the test lists: ${Object.keys(testMigrationLists).join(", ")}\n`,
  );
  process.exitCode = 2;
} else {
  await runCli(args, migrations);
}
