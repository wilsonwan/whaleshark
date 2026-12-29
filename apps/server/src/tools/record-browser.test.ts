import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  browserFilmFeature,
  browserOpenFeature,
  BrowserReadError,
  encodeDevicePicture,
  encodeDeviceSize,
  maxProofVideoBytes,
  maxProofVideoMs,
  permissionModes,
  type PermissionMode,
} from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi, type Mock } from "vite-plus/test";
import type { ClientRequester } from "../client-requester.ts";
import { FakePlatform } from "../devices/test-platform.ts";
import { change, fullPicture } from "../recordings/test-mp4.ts";
import { tick } from "./test-secrets.ts";
import { setup as setupSessions } from "./test-session-tools.ts";

const generation = "a".repeat(32);
const jpeg = Buffer.from("ffd8ffe000104a46", "hex");
const wide = { width: 1920, height: 1080 };
const secretPage = {
  part: "text" as const,
  url: "http://127.0.0.1/hidden-address",
  title: "Hidden title",
  text: "hidden text",
  next: null,
  truncated: false,
};

async function setup({
  mode = "full-access",
  use = true,
  isOld = false,
  began = async () => true,
}: {
  mode?: PermissionMode;
  use?: boolean;
  isOld?: boolean;
  began?: () => Promise<unknown>;
} = {}) {
  const dataDir = mkdtempSync(join(tmpdir(), "ws-record-browser-"));
  onTestFinished(() => rmSync(dataDir, { recursive: true }));
  const s = setupSessions({ mode, dataDir, devices: new FakePlatform() });
  const recordings = s.optionsForTools.recordings!();
  onTestFinished(() => recordings.close());
  const session = s.caller;
  s.sessions.send({ session, text: "Show it" });
  await tick();
  const films: {
    film: { transfer: number; ask: Mock<() => void>; close: Mock<() => void> };
    take: (data: Uint8Array) => void;
  }[] = [];
  const film = vi.fn<NonNullable<ClientRequester["film"]>>((_share, take) => {
    const made = {
      transfer: 5_000 + films.length,
      began: began(),
      ask: vi.fn<() => void>(),
      close: vi.fn<() => void>(),
    };
    films.push({ film: made, take });
    return made;
  });
  const open = vi.fn<NonNullable<ClientRequester["open"]>>(async () => ({
    url: secretPage.url,
    title: secretPage.title,
  }));
  const peer: ClientRequester = {
    features: [
      "clientRequests",
      "browserActions",
      ...(isOld ? [] : [browserFilmFeature, browserOpenFeature]),
    ],
    read: async () => secretPage,
    act: vi.fn(),
    ...(!isOld && { film, open }),
  };
  const on = { session, generation, shared: true, ...(use && { actions: true as const }) };
  const share = () => s.browser.announce(on, peer);
  const last = () => films.at(-1)!;
  const picture = (bytes: Buffer, isFull = false) => {
    const time = s.clock.now() >>> 0;
    for (const data of encodeDevicePicture({ isFull, isImage: false, time, bytes }, 64 * 1024))
      last().take(data);
  };
  const image = () => {
    const picture = { isFull: true, isImage: true, time: 0, bytes: jpeg };
    for (const data of encodeDevicePicture(picture, 64 * 1024)) last().take(data);
  };
  const show = () => {
    last().take(encodeDeviceSize(wide.width, wide.height));
    picture(fullPicture(), true);
    image();
  };
  const begin = async () => {
    const started = s.call("record_start", { browser: true });
    await tick();
    show();
    return started;
  };
  const pass = async (ms: number) => {
    await tick();
    s.clock.advance(ms);
    await tick();
  };
  const ended = (reason: "asked" | "person" | "failed", from = peer) =>
    s.browser.filmEnded({ transfer: last().film.transfer, reason }, from);
  const stop = async () => {
    const stopping = s.result<{ recording: string; seconds: number; note?: string }>(
      "record_stop",
      {},
    );
    await pass(800);
    return stopping;
  };
  const answer = (choice: "allow" | "deny") =>
    s.sessions.answer({
      session,
      request: s.data(session).request!.id,
      answer: { kind: "approval", choice },
    });
  return {
    ...s,
    session,
    recordings,
    films,
    film,
    peer,
    open,
    on,
    share,
    last,
    picture,
    image,
    begin,
    pass,
    ended,
    stop,
    answer,
  };
}

const runs = { text: JSON.stringify({ browser: true, recording: "runs" }) };

test("an agent films its own page without a share and loses the film on Stop", async () => {
  const s = await setup();
  s.browser.apps.connect(s.peer, "whaleshark-desktop");
  await s.result("browser_open", { url: secretPage.url });
  const { session, generation } = s.open.mock.calls[0]![0];
  expect(await s.begin()).toEqual(runs);
  expect(s.film.mock.calls[0]![0]).toEqual({ session, generation });
  await s.pass(500);
  s.browser.announce({ session, generation, shared: false }, s.peer);
  expect(s.last().film.close).toHaveBeenCalledOnce();
  expect(await s.stop()).toMatchObject({
    seconds: 0.5,
    note: "The recording ended because you no longer have access to the page you opened.",
  });
  expect(await s.call("record_start", { browser: true })).toMatchObject({
    error: expect.stringMatching(/^browser_not_shared/),
  });
});

test.each([
  ["127.0.0.1", "[::1]"],
  ["[::1]", "127.0.0.1"],
] as const)("a film ends when localhost switches from %s to %s", async (from, to) => {
  const s = await setup();
  s.browser.apps.connect(s.peer, "whaleshark-desktop");
  const open = async (host: string, path: string) => {
    const page = { url: `http://${host}:5050/${path}`, title: "Preview" };
    s.open.mockResolvedValueOnce(page);
    expect(await s.result("browser_open", { url: `http://localhost:5050/${path}` })).toEqual(page);
  };
  await open(from, "start");
  expect(await s.begin()).toEqual(runs);
  const first = s.last().film;
  await s.pass(300);
  await open(from, "next");
  expect(first.close).not.toHaveBeenCalled();
  s.picture(change());
  await s.pass(400);
  await open(to, "restart");
  expect(first.close).toHaveBeenCalledOnce();

  const again = await s.begin();
  if (!("text" in again)) throw new Error(JSON.stringify(again));
  const result = JSON.parse(again.text);
  expect(result).toMatchObject({
    recording: "runs",
    earlier: { seconds: 0.7, note: expect.stringContaining("showed its page no more") },
  });
  expect(s.recordings.take(s.session, result.earlier.recording)).toMatchObject({ duration: 700 });
  expect(s.film.mock.calls[1]![0]).toEqual(s.film.mock.calls[0]![0]);
  s.browser.filmEnded({ transfer: first.transfer, reason: "failed" }, s.peer);
  expect(s.last().film.close).not.toHaveBeenCalled();
});

test("a person's stop during a localhost retry ends the film before the new page loads", async () => {
  const s = await setup();
  s.browser.apps.connect(s.peer, "whaleshark-desktop");
  await s.result("browser_open", { url: secretPage.url });
  expect(await s.begin()).toEqual(runs);
  await s.pass(300);
  s.open.mockImplementationOnce(async (_params, _signal, sent) => {
    sent?.();
    s.ended("person");
    await s.pass(500);
    return { url: "http://[::1]/next", title: "Preview" };
  });
  await s.result("browser_open", { url: "http://localhost/next" });
  expect(s.last().film.close).toHaveBeenCalledOnce();
  expect(await s.stop()).toMatchObject({
    seconds: 0.3,
    note: expect.stringContaining("The person stopped it"),
  });
  expect(await s.call("record_start", { browser: true })).toMatchObject({
    error: expect.stringContaining("The person stopped the film"),
  });
});

test("approval to open an agent page does not also approve filming", async () => {
  const s = await setup({ mode: "ask" });
  s.browser.apps.connect(s.peer, "whaleshark-desktop");
  const opening = s.result("browser_open", { url: secretPage.url });
  await tick();
  s.answer("allow");
  await opening;
  const film = s.call("record_start", { browser: true });
  await tick();
  expect(s.sessions.fetch({ session: s.session }).items.at(-1)).toMatchObject({
    kind: "request",
    details: { kind: "approval", title: "Let the agent film the page it opened in Browser?" },
  });
  s.answer("deny");
  expect(await film).toHaveProperty("error");
  expect(s.film).not.toHaveBeenCalled();
});

test("an agent films the shared browser and speaks about it", async () => {
  const s = await setup();
  s.share();
  expect(await s.begin()).toEqual(runs);
  expect(s.film.mock.calls[0]![0]).toEqual({ session: s.session, generation });
  await s.pass(500);
  const said = s.result("record_say", { text: "I open the hidden list." });
  await s.pass(800);
  expect(await said).toEqual({ at: 0.5, takes: 2 });
  s.picture(change());
  const stopping = s.result<{ recording: string }>("record_stop", {});
  await s.pass(1_200);
  expect(s.last().film.ask).toHaveBeenCalled();
  s.image();
  s.ended("asked");
  const stopped = await stopping;
  expect(stopped).toEqual({
    recording: expect.any(String),
    seconds: 2.5,
    sentences: 1,
    megabytes: 0,
  });
  expect(s.last().film.close).toHaveBeenCalledTimes(1);
  expect(s.recordings.take(s.session, stopped.recording)).toMatchObject({
    ...wide,
    duration: 2_500,
    sentences: [{ at: 500, text: "I open the hidden list." }],
    poster: expect.any(String),
  });
  expect(s.logs.join("\n")).toContain("record_start, ok");
  expect(s.logs.join("\n")).not.toMatch(/hidden/i);
});

test("the browser and a device are not filmed in one call, nor two at a time", async () => {
  const s = await setup();
  s.share();
  expect(await s.call("record_start", { browser: true, device: "one" })).toMatchObject({
    error: expect.stringContaining("does not fit"),
  });
  await s.begin();
  for (const input of [{ browser: true }, {}])
    expect(await s.call("record_start", input)).toEqual({
      error: "failed: A recording of yours runs already. End it with record_stop.",
    });
  expect(s.films).toHaveLength(1);
  expect(s.last().film.close).not.toHaveBeenCalled();
});

test("only a browser that is shared for use is filmed, and filming shares none", async () => {
  const none = await setup();
  expect(await none.call("record_start", { browser: true })).toMatchObject({
    error: expect.stringMatching(/^browser_not_shared/),
  });
  const reading = await setup({ use: false });
  reading.share();
  expect(await reading.call("record_start", { browser: true })).toMatchObject({
    error: expect.stringContaining("read the browser but not use it"),
  });
  expect(reading.film).not.toHaveBeenCalled();
});

test("an older desktop app is named as what is missing", async () => {
  const s = await setup({ isOld: true });
  s.share();
  expect(await s.call("record_start", { browser: true })).toMatchObject({
    error: expect.stringContaining("desktop app of the person is too old"),
  });
});

test.each([
  ["share", "shares the browser with you no more"],
  ["app", "desktop app that shares the browser disconnected"],
  ["person", "The person stopped it"],
  ["browser", "showed its page no more"],
] as const)("what was filmed stays when the film ends by the %s", async (why, note) => {
  const s = await setup();
  s.share();
  await s.begin();
  await s.pass(700);
  if (why === "share") s.browser.announce({ ...s.on, shared: false }, s.peer);
  if (why === "app") s.browser.disconnect(s.peer);
  if (why === "person") s.ended("person");
  if (why === "browser") s.ended("failed");
  expect(s.last().film.close).toHaveBeenCalledTimes(1);
  await s.pass(5_000);
  expect(await s.call("record_say", { text: "Late" })).toMatchObject({
    error: expect.stringContaining("ended by itself"),
  });
  const stopped = await s.stop();
  expect(stopped).toMatchObject({ seconds: 0.7, note: expect.stringContaining(note) });
  expect(s.recordings.take(s.session, stopped.recording)?.poster).toBeDefined();
});

test("once the person stopped a film, the agent begins no other in that turn", async () => {
  const s = await setup();
  s.share();
  await s.begin();
  await s.pass(100);
  s.ended("person");
  await s.stop();
  expect(await s.call("record_start", { browser: true })).toMatchObject({
    error: expect.stringContaining("The person stopped the film"),
  });
  s.agent.report({ type: "turn-ended", outcome: "done" });
  await s.pass(100);
  s.sessions.send({ session: s.session, text: "Film it again" });
  await s.pass(100);
  expect(await s.begin()).toEqual(runs);
});

test("the person's stop counts while the agent waits for the last picture", async () => {
  const s = await setup();
  s.share();
  await s.begin();
  const stopping = s.stop();
  await s.pass(800);
  expect(s.last().film.ask).toHaveBeenCalled();
  expect(s.last().film.close).not.toHaveBeenCalled();
  s.ended("person");
  await stopping;
  expect(await s.begin()).toMatchObject({
    error: expect.stringContaining("The person stopped the film"),
  });
});

test("the person's stop counts after the server stops waiting for the last picture", async () => {
  const s = await setup();
  s.share();
  await s.begin();
  const stopping = s.stop();
  await s.pass(800);
  await s.pass(5_000);
  await stopping;
  expect(s.last().film.close).toHaveBeenCalledOnce();
  s.ended("person");
  expect(await s.begin()).toMatchObject({
    error: expect.stringContaining("The person stopped the film"),
  });
});

test("a late stop from a finished turn does not block the next turn", async () => {
  const s = await setup();
  s.share();
  await s.begin();
  s.agent.report({ type: "turn-ended", outcome: "done" });
  await s.pass(100);
  expect(s.last().film.ask).toHaveBeenCalled();
  expect(s.last().film.close).not.toHaveBeenCalled();
  s.sessions.send({ session: s.session, text: "Film it again" });
  await s.pass(100);
  s.ended("person");
  expect(await s.begin()).toMatchObject({ text: expect.stringContaining('"recording":"runs"') });
});

test("unsharing while the last pictures are on their way preserves the person's stop", async () => {
  const s = await setup();
  s.share();
  await s.begin();
  await s.pass(100);
  const { close } = s.last().film;
  expect(close).not.toHaveBeenCalled();
  s.ended("person");
  s.browser.announce({ ...s.on, shared: false }, s.peer);
  s.browser.announce({ ...s.on, generation: "b".repeat(32) }, s.peer);
  expect(close).toHaveBeenCalledOnce();
  expect(await s.call("record_start", { browser: true })).toMatchObject({
    error: expect.stringContaining("The person stopped the film"),
  });
  expect(s.films).toHaveLength(1);
  expect(await s.stop()).toMatchObject({ note: expect.stringContaining("The person stopped it") });
});

test("a press on stop before the film began counts too", async () => {
  let refuse = (_error: Error) => {};
  const s = await setup({
    began: () =>
      new Promise((_resolve, reject) => {
        refuse = reject;
      }),
  });
  s.share();
  const started = s.call("record_start", { browser: true });
  await tick();
  s.ended("person");
  expect(s.last().film.close).toHaveBeenCalledTimes(1);
  refuse(new BrowserReadError("not_allowed"));
  expect(await started).toMatchObject({ error: expect.stringMatching(/^not_allowed/) });
  expect(await s.call("record_start", { browser: true })).toMatchObject({
    error: expect.stringContaining("The person stopped the film"),
  });
  expect(s.films).toHaveLength(1);
});

test("only the app that films tells how its film ended", async () => {
  const s = await setup();
  s.share();
  await s.begin();
  await s.pass(100);
  s.ended("person", { ...s.peer });
  s.browser.filmEnded({ transfer: 1, reason: "person" }, s.peer);
  const stopping = s.stop();
  await s.pass(100);
  s.ended("asked");
  expect(await stopping).not.toHaveProperty("note");
});

test("it ends after 3 minutes, before its file is too large, and with the turn", async () => {
  const s = await setup();
  s.share();
  await s.begin();
  await s.pass(maxProofVideoMs);
  expect(s.last().film.ask).toHaveBeenCalled();
  s.ended("asked");
  expect(await s.stop()).toMatchObject({
    seconds: maxProofVideoMs / 1_000,
    note: expect.stringContaining("3 minutes"),
  });

  await s.begin();
  const large = Buffer.concat([change(), Buffer.alloc(4 * 1024 * 1024, 7)]);
  for (let sent = 0; sent <= maxProofVideoBytes; sent += large.length) {
    await s.pass(100);
    s.picture(large);
  }
  await s.pass(100);
  s.ended("asked");
  expect(await s.stop()).toMatchObject({ note: expect.stringContaining("its file reached") });

  await s.begin();
  await s.pass(300);
  s.agent.report({ type: "turn-ended", outcome: "done" });
  await s.pass(100);
  expect(s.last().film.ask).toHaveBeenCalled();
});

test("data that is no picture ends the film", async () => {
  const bytes = new Uint8Array(100);
  const s = await setup();
  s.share();
  await s.begin();
  await s.pass(100);
  s.last().take(encodeDevicePicture({ isFull: true, isImage: false, time: 0, bytes }, 64)[1]!);
  await s.pass(100);
  expect(await s.stop()).toMatchObject({
    note: expect.stringContaining("showed its page no more"),
  });
});

test("a browser that cannot be filmed leaves no recording and no reason of its own", async () => {
  const s = await setup({ began: () => Promise.reject(new Error("hidden reason")) });
  s.share();
  const answer = await s.call("record_start", { browser: true });
  expect(answer).toHaveProperty("error");
  expect(JSON.stringify([answer, s.logs])).not.toContain("hidden");
  expect(await s.call("record_stop", {})).toMatchObject({
    error: expect.stringContaining("No recording runs"),
  });
});

test.each(permissionModes)("%s asks before a film as before an action", async (mode) => {
  const s = await setup({ mode });
  s.share();
  const started = s.call("record_start", { browser: true });
  await tick();
  if (mode === "ask" || mode === "accept-edits") {
    expect(s.films).toHaveLength(0);
    expect(s.sessions.fetch({ session: s.session }).items.at(-1)).toMatchObject({
      kind: "request",
      details: { kind: "approval", title: "Let the agent film the browser that you share?" },
    });
    s.answer("allow");
    await tick();
  }
  if (!s.films.length) return expect(await started).toHaveProperty("error");
  s.last().take(encodeDeviceSize(wide.width, wide.height));
  s.picture(fullPicture(), true);
  expect(await started).toEqual(runs);
});

test("a refusal films nothing", async () => {
  const s = await setup({ mode: "ask" });
  s.share();
  const started = s.call("record_start", { browser: true });
  await tick();
  s.answer("deny");
  expect(await started).toMatchObject({ error: expect.stringMatching(/^not_allowed/) });
  expect(s.films).toHaveLength(0);
});
