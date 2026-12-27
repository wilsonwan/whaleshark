import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { userInfo } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { guestNoticesFeature } from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { claudeCodeId } from "../claude-code.ts";
import { readEvents } from "../record/test-reading.ts";
import {
  connect,
  dataDir,
  entityData,
  refusal,
  start,
  startSession,
  stop,
  timeline,
  turn,
  useSessionServers,
  waitForSession,
} from "../test-session-server.ts";
import { becomeHub, browser, chooseHub, closeBrowsersAfterEach } from "./test-guest-server.ts";

vi.setConfig({ testTimeout: 60_000 });
useSessionServers();
closeBrowsersAfterEach();

test("a person makes a link, a guest watches the agent live, and the stop ends it", async () => {
  const server = await start("guests");
  const client = await connect();
  const session = await startSession(client);
  const refused = await refusal(
    client.client.call("guests.make", { session, name: "Kim", scope: "all" }),
  );
  expect(refused.code).toBe("not_allowed");
  await becomeHub(client);
  const { features } = client.client.hello ?? {};
  expect(features).toContain(guestNoticesFeature);
  await client.client.call("notifications.subscribe", {});
  await client.client.call("guests.subscribe", {});
  const made = await client.client.call("guests.make", { session, name: "Kim", scope: "all" });
  const { guest, id, secret } = browser(made);
  expect((await guest.post("/open", { id, secret })).status).toBe(200);
  const page = await guest.watch(id);
  const running = turn(client, session, "Fly the kite");
  await page.has("Fly the kite");
  expect(await running).toBe("done");
  await page.has("Edited");
  await page.has("Ran a command");
  const told = JSON.stringify(page.lines);
  expect(told).not.toMatch(/pnpm test|passed|example\.com|lookup_issue|state.*open|"thinking"/);

  await waitForSession(client, session, ({ shared }) => shared?.watching === 1, "a guest");
  await client.waitForEvent(
    (event) =>
      event.name === "notifications.sent" &&
      event.data.notification.title === "A guest link was made for Kim",
  );
  await client.client.call("guests.stop", { link: id });
  await page.until(() => page.over);
  expect(page.lines.at(-1)).toEqual({ kind: "ended" });
  await waitForSession(client, session, ({ shared }) => !shared, "no link");
  const { key } = guest;
  await stop(server);

  const secrets = [secret, key];
  for (const file of readdirSync(dataDir, { encoding: "utf8", recursive: true })) {
    const path = join(dataDir, file);
    if (!statSync(path, { throwIfNoEntry: false })?.isFile()) continue;
    const bytes = readFileSync(path);
    for (const value of secrets)
      expect({ file, held: bytes.includes(value) }).toEqual({ file, held: false });
  }
  for (const value of [...secrets, "Kim"]) expect(server.stderr()).not.toContain(value);
  const events = readEvents(join(dataDir, "record")).filter(
    ({ attributes }) => attributes["whaleshark.guests.change"] !== undefined,
  );
  expect(events.map(({ attributes }) => attributes["whaleshark.guests.change"])).toEqual(
    expect.arrayContaining(["on", "made", "opened", "ended"]),
  );
  const record = JSON.stringify(readEvents(join(dataDir, "record")));
  for (const value of [...secrets, id, "Kim", "Fly the kite"]) expect(record).not.toContain(value);
});

test("open and reopened guest pages follow going back, undo and a replacement", async () => {
  await start("guests");
  const client = await connect();
  const session = await startSession(client, claudeCodeId);
  await becomeHub(client);
  await turn(client, session, "Keep the kite");
  await turn(client, session, "Paint it red");
  const item = (await timeline(client, session)).findLast((one) => one.kind === "user")!.id;
  const { guest, id, secret } = browser(
    await client.client.call("guests.make", { session, name: "Kim", scope: "all" }),
  );
  await guest.post("/open", { id, secret });
  const page = await guest.watch(id);
  await page.has("Paint it red");
  const check = async (copies: number, ...expected: string[]) => {
    await page.until(() => page.lines.filter((line) => line.kind === "start").length === copies);
    const again = await guest.watch(id);
    for (const view of [page, again]) {
      await view.has("Keep the kite");
      const start = view.lines.findLastIndex((line) => line.kind === "start" && line.fresh);
      const messages = view.lines
        .slice(start)
        .flatMap((line) =>
          "items" in line
            ? line.items.filter((one) => one.kind === "person").map((one) => one.text)
            : [],
        );
      expect(messages).toEqual(["Keep the kite", ...expected]);
    }
    again.response.destroy();
  };
  await client.client.call("sessions.goBack", { session, item, keepFiles: true });
  await check(2);
  await client.client.call("sessions.undoGoBack", { session, keepFiles: true });
  await check(3, "Paint it red");
  await client.client.call("sessions.goBack", { session, item, keepFiles: true });
  await turn(client, session, "Paint it blue");
  await page.has("Paint it blue");
  await check(4, "Paint it blue");
});

const runtime = `/run/user/${userInfo().uid}`;

test.skipIf(!existsSync(join(runtime, "bus")))(
  "under the service manager a guest watches too, and the unit is gone after the last link",
  async () => {
    await start("guests-service", { XDG_RUNTIME_DIR: runtime });
    const client = await connect();
    const session = await startSession(client);
    await becomeHub(client);
    const made = await client.client.call("guests.make", { session, name: "Kim", scope: "all" });
    const { guest, id, secret } = browser(made);
    expect((await guest.post("/open", { id, secret })).status).toBe(200);
    const page = await guest.watch(id);
    expect(await turn(client, session, "Fly the kite")).toBe("done");
    await page.has("Fly the kite");
    await client.client.call("guests.stop", { link: id });
    await page.until(() => page.over);
    await expect
      .poll(
        () =>
          guest.send("GET", "/").then(
            () => "served",
            () => "gone",
          ),
        { timeout: 10_000 },
      )
      .toBe("gone");
  },
);

test("a restart keeps the address, the guest and the stop", async () => {
  const first = await start("guests");
  const client = await connect();
  const session = await startSession(client);
  await becomeHub(client);
  const kept = await client.client.call("guests.make", { session, name: "Kim", scope: "all" });
  const gone = await client.client.call("guests.make", { session, name: "Lee", scope: "all" });
  const { guest, id, secret } = browser(kept);
  await guest.post("/open", { id, secret });
  await client.client.call("guests.stop", { link: gone.link.id });
  await stop(first);
  await start("guests");
  const again = await connect();
  const { links } = await again.client.call("guests.subscribe", {});
  expect(links.map(({ name, until }) => [name, until])).toEqual([["Kim", kept.link.until]]);
  await expect
    .poll(async () => (await guest.watch(id).catch(() => undefined))?.status, { timeout: 15_000 })
    .toBe(200);
  const late = browser(gone);
  expect((await late.guest.post("/open", { id: late.id, secret: late.secret })).status).toBe(404);
});

test("another hub, or none, ends every link", async () => {
  await start("guests");
  const client = await connect();
  const session = await startSession(client);
  await becomeHub(client);
  const { guest, id, secret } = browser(
    await client.client.call("guests.make", { session, name: "Kim", scope: "all" }),
  );
  await guest.post("/open", { id, secret });
  const page = await guest.watch(id);
  await chooseHub(client, null);
  await page.until(() => page.over);
  expect(await client.client.call("guests.subscribe", {})).toMatchObject({ on: false, links: [] });
  expect((await entityData(client, "session", session)).shared).toBeUndefined();
  expect((await refusal(client.client.call("guests.switch", { on: true }))).code).toBe(
    "not_allowed",
  );
});

test("the database keeps no secret of a link that ended", async () => {
  const server = await start("guests");
  const client = await connect();
  const session = await startSession(client);
  await becomeHub(client);
  const { link } = await client.client.call("guests.make", { session, name: "Kim", scope: "all" });
  await client.client.call("guests.stop", { link: link.id });
  await stop(server);
  const db = new DatabaseSync(join(dataDir, "server.db"), { readOnly: true });
  try {
    expect(db.prepare("SELECT count(*) AS n FROM guest_links").get()?.n).toBe(0);
  } finally {
    db.close();
  }
});
