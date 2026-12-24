import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { throughHub } from "../apps/server/src/hub/test-reach.ts";
import {
  KeyHolder,
  sshdPath,
  sshPortVariable,
  TestSshd,
} from "../apps/server/src/phones/test-sshd.ts";
import {
  connectProtocolClient,
  killStartedServers,
  startProcess,
  temporaryFolder,
  withTimeout,
  type ProtocolClient,
  type ServerProcess,
} from "../apps/server/src/test-support.ts";
import { hubReachFeature, type KnownEvent } from "../packages/protocol/src/index.ts";
import { median, type Times } from "./speed-comparison.ts";

const waitMs = 60_000;
const timesOpened = 7;
const timesStarted = 3;

export interface ScenarioOptions {
  /** The folder of the version whose server runs. */
  checkout: string;
  /** How many turns the long session has. */
  turns?: number;
  withTwoComputers: boolean;
}

/** Why the part with two computers cannot run with this version on this computer, if it cannot. */
export function whyOneComputer(checkout: string): string | undefined {
  if (sshdPath === undefined) return "There is no SSH server here";
  const hub = join(checkout, "packages/protocol/src/hub.ts");
  if (!existsSync(hub) || !readFileSync(hub, "utf8").includes(`"${hubReachFeature}"`))
    return "A version is too old to reach a computer through a hub";
  return undefined;
}

type EndWork = () => unknown;

async function timed<T>(work: () => Promise<T>): Promise<{ ms: number; value: T }> {
  const start = performance.now();
  const value = await work();
  return { ms: performance.now() - start, value };
}

interface Computer {
  home: string;
  dataDir: string;
}

function makeComputer(root: string, name: string): Computer {
  const home = join(root, `${name}-home`);
  mkdirSync(join(home, ".ssh"), { recursive: true, mode: 0o700 });
  return { home, dataDir: join(root, name) };
}

async function startServer(
  checkout: string,
  setup: string,
  { home, dataDir }: Computer,
  env: NodeJS.ProcessEnv = {},
): Promise<ServerProcess> {
  const entry = join(checkout, "apps/server/src/test-entry.ts");
  const server = startProcess(["--disable-sigusr1", entry, setup, "run", "--data-dir", dataDir], {
    env: { HOME: home, WHALESHARK_FAKE_PACED: "0", WHALESHARK_TERMINAL_HOST: "detached", ...env },
  });
  await server.waitForLog(/^Listening on /m, waitMs);
  return server;
}

async function stopServer(server: ServerProcess): Promise<void> {
  server.child.kill("SIGTERM");
  await withTimeout(server.exited, waitMs, "the server to stop");
}

const connectTo = ({ dataDir }: Computer) => connectProtocolClient(join(dataDir, "server.sock"));

/** Waits for the first event after `from` that `match` accepts, and reads each event only once. */
function eventAfter(
  client: ProtocolClient,
  from: number,
  match: (event: KnownEvent) => boolean,
  what: string,
): Promise<true> {
  let read = from;
  return client.waitForChange(
    () => {
      while (read < client.events.length) if (match(client.events[read++]!)) return true;
      return undefined;
    },
    waitMs,
    () => `Timed out waiting for ${what}`,
  );
}

const isAnswer = (session: string) => (event: KnownEvent) =>
  event.name === "timeline.changed" &&
  event.data.session === session &&
  event.data.items.some(({ kind }) => kind !== "user");

function endOfTurn(session: string) {
  let hasBegun = false;
  return (event: KnownEvent) => {
    if (event.name !== "directory.changed") return false;
    for (const entity of event.data.entities) {
      if (entity.kind !== "session" || entity.id !== session) continue;
      if (entity.data.state === "working") hasBegun = true;
      else if (hasBegun) return true;
    }
    return false;
  };
}

interface TurnTimes {
  accepted: number;
  firstOutput: number;
  whole: number;
}

async function timeTurn(client: ProtocolClient, session: string, text: string): Promise<TurnTimes> {
  const from = client.events.length;
  const start = performance.now();
  const since = () => performance.now() - start;
  const [accepted, firstOutput, whole] = await Promise.all([
    client.client.call("sessions.send", { session, text }).then(since),
    eventAfter(client, from, isAnswer(session), "the first output").then(since),
    eventAfter(client, from, endOfTurn(session), "the turn to end").then(since),
  ]);
  return { accepted, firstOutput, whole };
}

async function openSession(client: ProtocolClient, session: string) {
  await client.client.call("directory.subscribe", {});
  return client.client.call("timeline.subscribe", { session });
}

async function readWholeSession({ client }: ProtocolClient, session: string): Promise<void> {
  let before: number | undefined;
  for (;;) {
    const page = await client.call("timeline.fetch", {
      session,
      ...(before !== undefined && { before }),
    });
    if (!page.older) return;
    before = page.items[0]!.seq;
  }
}

async function oneComputer(root: string, checkout: string, turns: number, ends: EndWork[]) {
  const computer = makeComputer(root, "one");
  const folder = join(root, "project");
  mkdirSync(folder);
  const first = await timed(() => startServer(checkout, "sessions", computer));
  const writer = await connectTo(computer);
  ends.push(() => writer.close());
  const { client } = writer;
  await client.call("directory.subscribe", {});
  const { project } = await client.call("projects.add", { path: folder });
  await client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  const { session } = await client.call("sessions.start", { project: project.id, agent: "fake" });
  await client.call("timeline.subscribe", { session: session.id });

  await timeTurn(writer, session.id, "default");
  const times: TurnTimes[] = [];
  for (let turn = 1; turn < turns; turn++)
    times.push(await timeTurn(writer, session.id, "default"));
  writer.close();

  const started: number[] = [];
  let server = first.value;
  for (let time = 0; time < timesStarted; time++) {
    await stopServer(server);
    const again = await timed(() => startServer(checkout, "sessions", computer));
    started.push(again.ms);
    server = again.value;
  }
  const opened: number[] = [];
  const read: number[] = [];
  for (let time = 0; time < timesOpened; time++) {
    const one = await connectTo(computer);
    ends.push(() => one.close());
    opened.push((await timed(() => openSession(one, session.id))).ms);
    read.push((await timed(() => readWholeSession(one, session.id))).ms);
    one.close();
  }
  const reader = await connectTo(computer);
  ends.push(() => reader.close());
  await openSession(reader, session.id);
  const stream = await timeTurn(reader, session.id, "large");
  reader.close();
  await stopServer(server);

  const middle = (of: keyof TurnTimes) => median(times.map((each) => each[of]));
  return {
    "start, nothing there yet": first.ms,
    "start, with a long session": median(started),
    "open the long session": median(opened),
    "read all of it": median(read),
    "send a message": middle("accepted"),
    "a turn with six tools": middle("whole"),
    "first output of a long answer": stream.firstOutput,
    "all of a long answer": stream.whole,
  };
}

async function serverId({ client }: ProtocolClient): Promise<string> {
  const { entities } = await client.call("directory.subscribe", {});
  for (const entity of entities)
    if (entity.kind === "machine" && entity.data.serverId) return entity.data.serverId;
  throw new Error("The directory has no computer with an id");
}

async function chooseHub({ client }: ProtocolClient, hub: string): Promise<void> {
  const stamp = { at: Date.now(), count: 1, by: "speed" };
  await client.call("savedSettings.put", {
    settings: [{ name: "hub.computer", value: hub, stamp }],
  });
  await client.call("hub.reach", { hub, on: true });
}

async function twoComputers(root: string, checkout: string, ends: EndWork[]) {
  const start = async (name: string) => {
    const computer = makeComputer(root, name);
    const sshd = await TestSshd.start(root, computer.home);
    ends.push(() => sshd.stop());
    const server = await startServer(checkout, "phones", computer, {
      [sshPortVariable]: String(sshd.port),
    });
    const app = await connectTo(computer);
    ends.push(() => app.close());
    return { ...computer, sshd, server, app, id: await serverId(app) };
  };
  const [hub, other] = await Promise.all([start("hub"), start("two")]);
  await chooseHub(hub.app, hub.id);
  await chooseHub(other.app, hub.id);
  await hub.app.client.call("hub.subscribe", {});

  const joined = await timed(async () => {
    const from = hub.app.events.length;
    const { key } = await other.app.client.call("hub.key", { hub: hub.id });
    const admitted = await hub.app.client.call("hub.admit", {
      computer: other.id,
      name: "Two",
      key,
    });
    if (admitted.state !== "admitted") throw new Error("The hub did not let the computer in");
    const { user, addresses } = admitted;
    const [type, encoded] = hub.sshd.hostKey.split(" ") as [string, string];
    await other.app.client.call("hub.join", {
      hub: hub.id,
      user,
      addresses,
      hostKeys: [{ type, encoded }],
    });
    await eventAfter(
      hub.app,
      from,
      (event) =>
        event.name === "hub.changed" && event.data.reach?.computers.includes(other.id) === true,
      "the computer to be reached through the hub",
    );
  });

  const device = new KeyHolder(root, other.sshd);
  ends.push(() => device.close());
  writeFileSync(
    join(other.home, ".ssh/authorized_keys"),
    `restrict ssh-ed25519 ${device.sshKey}\n`,
    { mode: 0o600 },
  );
  const way = await throughHub(join(root, "way.sock"), join(hub.dataDir, "server.sock"), other.id);
  ends.push(() => way.close());
  const signedIn = await timed(() => device.run("true", { args: way.args }));
  if (signedIn.value.code !== 0) throw new Error("Signing in through the hub failed");
  await Promise.all([stopServer(hub.server), stopServer(other.server)]);
  return { "join a hub": joined.ms, "sign in through the hub": signedIn.ms };
}

/** Plays the scenario once against the servers of a version, in temporary folders, and times it. */
export async function playScenario({
  checkout,
  turns = 100,
  withTwoComputers,
}: ScenarioOptions): Promise<Times> {
  const { path: root, remove } = await temporaryFolder();
  const ends: EndWork[] = [];
  try {
    return {
      ...(await oneComputer(root, checkout, turns, ends)),
      ...(withTwoComputers && (await twoComputers(root, checkout, ends))),
    };
  } finally {
    for (const end of ends.reverse()) await end();
    killStartedServers();
    await remove();
  }
}
