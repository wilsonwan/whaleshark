import { runStandIn } from "./pi-scripts.ts";
try {
  await runStandIn(process.argv.slice(2));
} catch {
  console.error("The Pi stand-in failed.");
  process.exitCode = 1;
}
