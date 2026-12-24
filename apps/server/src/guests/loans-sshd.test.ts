import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import type { GuestLoan, ParsedParams, Result } from "@whaleshark/protocol";
import { afterEach, describe, expect, test } from "vite-plus/test";
import { hubGuestsWord } from "../hub/program.ts";
import { holder, registerPhoneHooks, sshd, withoutSshd } from "../phones/test-phones-sshd.ts";
import { sshPortVariable } from "../phones/test-sshd.ts";
import { connect, dataDir, root, start, stop, turn } from "../test-session-server.ts";
import { connectProtocolClient, startTestServer, type ProtocolClient } from "../test-support.ts";
import { loansGreeting } from "./loan-wire.ts";
import { answersOf, at, TestGuest } from "./test-guest.ts";

const word = "word ";
const guests: TestGuest[] = [];
afterEach(() => {
  for (const guest of guests.splice(0)) guest.close();
});

async function serverId(app: ProtocolClient): Promise<string> {
  const { entities } = await app.client.call("directory.subscribe", {});
  for (const entity of entities) if (entity.kind === "machine") return entity.data.serverId!;
  throw new Error("The directory has no machine");
}

let stamps = 0;
async function choose(app: ProtocolClient, value: string | null): Promise<void> {
  const stamp = { at: Date.now(), count: ++stamps, by: "test" };
  await app.client.call("savedSettings.put", {
    settings: [{ name: "hub.computer", value, stamp }],
  });
}

const startHub = () => start("phones", { [sshPortVariable]: String(sshd.port) });

/** Another computer, with a server and a folder of its own. */
function startOther() {
  const data = join(root, "other-data");
  const otherHome = join(root, "other-home");
  mkdirSync(join(otherHome, "shop"), { recursive: true, mode: 0o700 });
  const server = startTestServer("sessions", ["run", "--data-dir", data], {
    env: { HOME: otherHome, WHALESHARK_FAKE_PACED: "0", WHALESHARK_TERMINAL_HOST: "detached" },
  });
  return { server, data, shop: join(otherHome, "shop") };
}

async function connectOther({ server, data }: ReturnType<typeof startOther>) {
  await server.waitForLog(/^Listening on /m);
  return connectProtocolClient(join(data, "server.sock"));
}

async function joinHub(hub: ProtocolClient, other: ProtocolClient, name: string): Promise<string> {
  const [id, computer] = [await serverId(hub), await serverId(other)];
  await choose(other, id);
  const { key } = await other.client.call("hub.key", { hub: id });
  const admitted = await hub.client.call("hub.admit", { computer, name, key });
  if (admitted.state !== "admitted") throw new Error(JSON.stringify(admitted));
  const [type, encoded] = sshd.hostKey.split(" ") as [string, string];
  const { user, addresses } = admitted;
  await other.client.call("hub.join", { hub: id, user, addresses, hostKeys: [{ type, encoded }] });
  return computer;
}

async function sessionOf(app: ProtocolClient, path: string): Promise<string> {
  const { project } = await app.client.call("projects.add", { path });
  await app.client.call("projects.setTrust", { project: project.id, trust: "trusted" });
  const { session } = await app.client.call("sessions.start", {
    project: project.id,
    agent: "fake",
  });
  return session.id;
}

async function open(made: Result<"guests.make">) {
  const { port, hash } = new URL(made.address);
  const [id = "", secret = ""] = hash.slice(1).split(".");
  const guest = new TestGuest(Number(port));
  guests.push(guest);
  expect((await guest.post("/open", { id, secret })).status).toBe(200);
  return { guest, id, page: await guest.watch(id) };
}

const chosen = (loan: GuestLoan, computer: string): ParsedParams<"guests.make"> => ({
  session: loan.session,
  name: loan.name,
  scope: loan.scope,
  lasts: loan.lasts,
  suggest: false,
  files: false,
  from: { computer, loan: loan.id },
});

describe.skipIf(withoutSshd)("sessions of other computers over SSH", { timeout: 90_000 }, () => {
  registerPhoneHooks();

  test("a guest watches a session of another computer, and it goes on after either restarts", async () => {
    let hub = await startHub();
    let app = await connect();
    await choose(app, await serverId(app));
    await app.client.call("guests.switch", { on: true });
    await app.client.call("notifications.subscribe", {});
    let other = startOther();
    let desk = await connectOther(other);
    const computer = await joinHub(app, desk, "Desk");
    await desk.client.call("notifications.subscribe", {});
    const session = await sessionOf(desk, other.shop);
    expect(await turn(desk, session, "Fly the kite")).toBe("done");

    const { loan } = await desk.client.call("guests.lend", { session, name: "Kim", scope: "all" });
    const made = await app.client.call("guests.make", chosen(loan, computer));
    const { guest, id, page } = await open(made);
    await page.has("Fly the kite");
    expect(await turn(desk, session, "Mend the kite")).toBe("done");
    await page.has("Mend the kite");
    await page.has("Ran a command");
    const told = await desk.waitForEvent(
      (event) => event.name === "notifications.sent" && event.data.notification.guest === loan.id,
    );
    expect(told).toMatchObject({ data: { notification: { cause: "guest-link" } } });
    const links = () => app.client.call("hub.follow", {});
    await expect
      .poll(async () => (await links()).notices.map(({ notice }) => notice.guest), {
        timeout: 20_000,
      })
      .toContain(loan.id);
    expect(
      app.events.filter(
        ({ name, data }) =>
          name === "notifications.sent" && JSON.stringify(data).includes("guest-link"),
      ),
    ).toEqual([]);
    for (const file of ["server.db", "server.db-wal"]) {
      const path = join(dataDir, file);
      if (existsSync(path))
        for (const text of ["Ran a command", "Edited "])
          expect(readFileSync(path).includes(text), `${file} holds ${text}`).toBe(false);
    }

    desk.close();
    await stop(other.server);
    await page.until(() => page.lines.some((line) => line.kind === "away" && line.away), "away");
    other = startOther();
    desk = await connectOther(other);
    await page.until(() => page.lines.at(-1)?.kind === "away" && !isAway(page), "back", 30_000);
    expect(page.over).toBe(false);

    await stop(hub);
    await page.until(() => page.over);
    hub = await startHub();
    app = await connect();
    await expect
      .poll(
        async () => {
          const again = await guest.watch(id).catch(() => undefined);
          if (again?.status !== 200) return [];
          await sleep(1000);
          return again.texts;
        },
        { timeout: 40_000, interval: 500 },
      )
      .toContain("Mend the kite");

    await desk.client.call("guests.takeBack", { loan: loan.id });
    await expect
      .poll(async () => (await app.client.call("guests.subscribe", {})).links)
      .toEqual([]);
    expect((await guest.watch(id)).status).toBe(404);
    desk.close();
  });

  test("a computer that floods the hub slows neither the person nor another computer", async () => {
    const hub = await startHub();
    const app = await connect();
    await choose(app, await serverId(app));
    await app.client.call("guests.switch", { on: true });
    const member = holder();
    const lamp = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    const key = Buffer.from(member.publicKey).toString("base64");
    const admitted = await app.client.call("hub.admit", { computer: lamp, name: "Lamp", key });
    expect(admitted.state).toBe("admitted");
    const other = startOther();
    const desk = await connectOther(other);
    const computer = await joinHub(app, desk, "Desk");
    const session = await sessionOf(desk, other.shop);
    const { loan } = await desk.client.call("guests.lend", { session, name: "Kim", scope: "all" });
    const made = await app.client.call("guests.make", chosen(loan, computer));
    const { page } = await open(made);

    const bad = { ...loan, id: "AAAAAAAAAAAAAAAA", name: "Lee" };
    const flooding = member.spawn([], hubGuestsWord);
    flooding.stdin!.on("error", () => {});
    const about = { loan: bad.id };
    flooding.stdin!.write(loansGreeting);
    const making = app.client.call("guests.make", chosen(bad, lamp));
    await sleep(1000);
    const first = { ...about, session, scope: "all", lasts: "day", left: 1000_000, title: "" };
    flooding.stdin!.write(
      `${JSON.stringify({ is: "copy", ...first, name: "AAAAAAAAAAAA" })}\n${JSON.stringify({ is: "copied", ...about })}\n`,
    );
    await making;

    const calm = await answersOf(app, 1500);
    let n = 0;
    let isOver = false;
    const pour = () => {
      while (!isOver) {
        const item = { n: ++n, kind: "answer", text: word.repeat(12_000), state: "live" };
        const line = { is: "items", ...about, items: [item], first: 1 };
        if (!flooding.stdin!.write(`${JSON.stringify(line)}\n`)) return;
      }
    };
    flooding.stdin!.on("drain", pour);
    pour();
    await sleep(500);
    const flooded = await answersOf(app, 5000);
    const shown = (times: number[]) =>
      `${at(times, 0.5).toFixed(1)} / ${at(times, 0.95).toFixed(1)}`;
    const said = `ms for half / 95% of the answers: ${shown(calm)} calm, ${shown(flooded)} while a computer floods (${n} pieces)`;
    process.stdout.write(`${said}\n`);
    expect(at(flooded, 0.95), said).toBeLessThan(50);
    expect(await turn(desk, session, "Fly the kite")).toBe("done");
    await page.has("Fly the kite");
    isOver = true;
    flooding.kill();
    desk.close();
    expect(hub.stderr()).not.toContain("guest program ended");
  });
});

const isAway = (page: { lines: readonly object[] }): boolean =>
  (page.lines.findLast((line) => "away" in line) as { away: boolean } | undefined)?.away === true;
