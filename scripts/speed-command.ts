import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { comparisonText, timesText, type Pair, type Times } from "./speed-comparison.ts";
import { playScenario, whyOneComputer } from "./speed-scenario.ts";
import { commitOf, prepareVersions, UnknownVersion } from "./speed-versions.ts";

const defaultRepeats = { alone: 5, compared: 12 };
const mostRepeats = 200;

export const usage = `How long the server takes for a fixed scenario with the test agent: start, open a long
session, send, tool calls, stream, and two computers.

  node scripts/speed.ts                      The times of this checkout.
  node scripts/speed.ts --against <version>  Is this checkout slower or faster than a branch, a
                                             tag or a commit? What is not committed counts too.

  --repeats <number>  How often each version runs. ${defaultRepeats.compared} with --against, ${defaultRepeats.alone} without it.

Keep the computer quiet meanwhile. A difference says nothing about why: ask the record of a
server for that, with pnpm -s server record help.`;

export interface SpeedArgs {
  against: string | undefined;
  repeats: number;
}

export function parseSpeedArgs(args: readonly string[]): SpeedArgs | "help" | { error: string } {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        against: { type: "string" },
        repeats: { type: "string" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (error) {
    return { error: (error as Error).message };
  }
  if (values.help) return "help";
  const { against } = values;
  if (against === "") return { error: "--against needs a version." };
  const repeats = Number(
    values.repeats ?? (against === undefined ? defaultRepeats.alone : defaultRepeats.compared),
  );
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > mostRepeats)
    return { error: `--repeats needs a whole number from 1 to ${mostRepeats}.` };
  return { against, repeats };
}

type Play = (checkout: string) => Promise<Times>;

/** Runs both versions in turns. Which one goes first changes each time. */
export async function playPairs(
  { before, now }: { before: string; now: string },
  repeats: number,
  play: Play,
  tell: (text: string) => void,
): Promise<Pair[]> {
  tell("Once each to warm up");
  await play(before);
  await play(now);
  const pairs: Pair[] = [];
  for (let repeat = 1; repeat <= repeats; repeat++) {
    tell(`Repeat ${repeat} of ${repeats}`);
    if (repeat % 2) pairs.push({ before: await play(before), now: await play(now) });
    else {
      const later = await play(now);
      pairs.push({ before: await play(before), now: later });
    }
  }
  return pairs;
}

const checkout = fileURLToPath(new URL("..", import.meta.url));
const tell = (text: string) => void process.stderr.write(`${text}\n`);

/** Plays the same parts of the scenario with each of these versions. */
function playerFor(folders: readonly string[]): Play {
  const why = folders.map(whyOneComputer).find((reason) => reason !== undefined);
  if (why !== undefined) tell(`${why}, so the part with two computers is left out.`);
  return (folder) => playScenario({ checkout: folder, withTwoComputers: why === undefined });
}

/** Resolves with the exit code: 0 also when something is slower, 2 when the question is wrong. */
export async function runSpeed(args: readonly string[]): Promise<number> {
  const asked = parseSpeedArgs(args);
  if (asked === "help") {
    console.log(usage);
    return 0;
  }
  if ("error" in asked) {
    tell(`${asked.error}\n\n${usage}`);
    return 2;
  }
  const { against, repeats } = asked;
  if (against === undefined) {
    const play = playerFor([checkout]);
    tell("Once to warm up");
    await play(checkout);
    const runs: Times[] = [];
    for (let repeat = 1; repeat <= repeats; repeat++) {
      tell(`Repeat ${repeat} of ${repeats}`);
      runs.push(await play(checkout));
    }
    console.log(timesText(runs));
    return 0;
  }
  let commit;
  try {
    commit = commitOf(checkout, against);
  } catch (error) {
    if (!(error instanceof UnknownVersion)) throw error;
    tell(error.message);
    return 2;
  }
  tell(`Setting up ${commit} and this checkout`);
  const versions = prepareVersions(checkout, commit);
  try {
    const play = playerFor([versions.before, versions.now]);
    console.log(comparisonText(await playPairs(versions, repeats, play, tell), commit));
  } finally {
    versions.remove();
  }
  return 0;
}
