import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { withCleanEnd } from "./clean-end.ts";
import { makeLargeProject } from "./large-project.ts";
import { amountsText } from "./speed-amounts.ts";
import { playApp, touchedText, whyNoApp } from "./speed-app.ts";
import { comparisonText, timesText, type Pair, type Times } from "./speed-comparison.ts";
import { playProject, type ProjectPlay } from "./speed-project.ts";
import { playScenario, whyOneComputer } from "./speed-scenario.ts";
import { commitOf, hasFile, prepareVersions, UnknownVersion } from "./speed-versions.ts";

const defaultRepeats = { alone: 5, compared: 12 };
const mostRepeats = 200;
const sinceProjects = "packages/protocol/src/missions.ts";

export const usage = `How long the server takes for a fixed scenario with the test agent: start, open a long
session, send, tool calls, stream, and two computers.

  node scripts/speed.ts                      The times of this checkout.
  node scripts/speed.ts --against <version>  Is this checkout slower or faster than a branch, a
                                             tag or a commit? What is not committed counts too.
  node scripts/speed.ts --project            The times of the server with a large made-up project,
                                             and while 16 of its sessions work. Also with --against.
  node scripts/speed.ts --project --app      The times of the desktop app with that project. Run
                                             pnpm build first. It shows a window for a while. To
                                             compare, run it in two checkouts. Only on Linux.

  --repeats <number>  How often each version runs. ${defaultRepeats.compared} with --against, ${defaultRepeats.alone} without it.

Keep the computer quiet meanwhile. A difference says nothing about why: ask the record of a
server for that, with pnpm -s server record help.`;

export interface SpeedArgs {
  against: string | undefined;
  repeats: number;
  /** What is timed with the large project, when it is not the usual scenario. */
  project?: "server" | "app";
}

interface WrongQuestion {
  error: string;
  /** Whether the sentence says it all, so that the help does not follow it. */
  plain?: true;
}

export function parseSpeedArgs(args: readonly string[]): SpeedArgs | "help" | WrongQuestion {
  let values;
  try {
    ({ values } = parseArgs({
      args: [...args],
      options: {
        against: { type: "string" },
        repeats: { type: "string" },
        project: { type: "boolean" },
        app: { type: "boolean" },
        help: { type: "boolean", short: "h" },
      },
    }));
  } catch (error) {
    return { error: (error as Error).message };
  }
  if (values.help) return "help";
  const { against, project, app } = values;
  if (against === "") return { error: "--against needs a version." };
  if (app && !project) return { error: "--app needs --project.", plain: true };
  if (app && against !== undefined)
    return {
      error: "--app does not go with --against. Run it in two checkouts to compare.",
      plain: true,
    };
  const repeats = Number(
    values.repeats ?? (against === undefined ? defaultRepeats.alone : defaultRepeats.compared),
  );
  if (!Number.isInteger(repeats) || repeats < 1 || repeats > mostRepeats)
    return { error: `--repeats needs a whole number from 1 to ${mostRepeats}.` };
  return { against, repeats, ...(project && { project: app ? "app" : "server" }) };
}

/** Runs both versions in turns. Which one goes first changes each time. */
export async function playPairs<T>(
  { before, now }: { before: string; now: string },
  repeats: number,
  play: (checkout: string) => Promise<T>,
  tell: (text: string) => void,
): Promise<{ before: T; now: T }[]> {
  tell("Once each to warm up");
  await play(before);
  await play(now);
  const pairs: { before: T; now: T }[] = [];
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

async function playAlone<T>(repeats: number, play: () => Promise<T>): Promise<T[]> {
  tell("Once to warm up");
  await play();
  const runs: T[] = [];
  for (let repeat = 1; repeat <= repeats; repeat++) {
    tell(`Repeat ${repeat} of ${repeats}`);
    runs.push(await play());
  }
  return runs;
}

type Play = (checkout: string) => Promise<Times>;

/** Plays the same parts of the scenario with each of these versions. */
function playerFor(folders: readonly string[]): Play {
  const why = folders.map(whyOneComputer).find((reason) => reason !== undefined);
  if (why !== undefined) tell(`${why}, so the part with two computers is left out.`);
  return (folder) => playScenario({ checkout: folder, withTwoComputers: why === undefined });
}

function makeProject(folder: string) {
  tell("Making the large project");
  return makeLargeProject(folder, mkdtempSync(join(tmpdir(), "ws-")));
}

/** Plays the scenario of the large project, which each version makes for itself. */
async function projectPlayer(folders: readonly string[]) {
  const made = new Map<string, Awaited<ReturnType<typeof makeProject>>>();
  for (const folder of folders) made.set(folder, await makeProject(folder));
  return (folder: string): Promise<ProjectPlay> => playProject(folder, made.get(folder)!);
}

const answered = (...texts: string[]) => {
  console.log(texts.join("\n\n"));
  return 0;
};

async function timeAlone({ repeats, project }: SpeedArgs): Promise<number> {
  if (project === undefined) {
    const play = playerFor([checkout]);
    return answered(timesText(await playAlone(repeats, () => play(checkout))));
  }
  if (project === "server") {
    const play = await projectPlayer([checkout]);
    const runs = await playAlone(repeats, () => play(checkout));
    return answered(
      timesText(runs.map(({ times }) => times)),
      amountsText({ usually: runs.map(({ amounts }) => amounts) }),
    );
  }
  const made = await makeProject(checkout);
  const runs = await playAlone(repeats, () => playApp(checkout, made));
  return answered(
    timesText(runs.map(({ times }) => times)),
    touchedText(runs.map(({ touched }) => touched)),
  );
}

async function timeAgainst(commit: string, { repeats, project }: SpeedArgs): Promise<number> {
  tell(`Setting up ${commit} and this checkout`);
  const versions = prepareVersions(checkout, commit);
  try {
    const folders = [versions.before, versions.now];
    if (project === undefined) {
      const pairs: Pair[] = await playPairs(versions, repeats, playerFor(folders), tell);
      return answered(comparisonText(pairs, commit));
    }
    const pairs = await playPairs(versions, repeats, await projectPlayer(folders), tell);
    return answered(
      comparisonText(
        pairs.map(({ before, now }) => ({ before: before.times, now: now.times })),
        commit,
      ),
      amountsText({
        [commit]: pairs.map(({ before }) => before.amounts),
        "this checkout": pairs.map(({ now }) => now.amounts),
      }),
    );
  } finally {
    versions.remove();
  }
}

/** Resolves with the exit code: 0 also when something is slower, 2 when the question is wrong. */
export async function runSpeed(args: readonly string[]): Promise<number> {
  const asked = parseSpeedArgs(args);
  if (asked === "help") {
    console.log(usage);
    return 0;
  }
  if ("error" in asked) {
    tell(asked.plain ? asked.error : `${asked.error}\n\n${usage}`);
    return 2;
  }
  const { against, project } = asked;
  const refused = project === "app" ? whyNoApp(checkout) : undefined;
  if (refused !== undefined) {
    tell(refused);
    return 2;
  }
  let time = () => timeAlone(asked);
  if (against !== undefined) {
    let commit: string;
    try {
      commit = commitOf(checkout, against);
    } catch (error) {
      if (!(error instanceof UnknownVersion)) throw error;
      tell(error.message);
      return 2;
    }
    if (project !== undefined && !hasFile(checkout, commit, sinceProjects)) {
      tell(`${commit} is from before projects existed, so its server cannot be timed with one.`);
      return 2;
    }
    time = () => timeAgainst(commit, asked);
  }
  return project === undefined ? time() : withCleanEnd(time);
}
