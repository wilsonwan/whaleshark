import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ClientConnection,
  androidAppName,
  browserOpenFeature,
  encodeMessage,
  permissionModes,
  preamble,
  type BrowserOpenParams,
  type ClientOptions,
  type PermissionMode,
} from "@whaleshark/protocol";
import { expect, onTestFinished, test, vi } from "vite-plus/test";
import { ServerConnection, type ClientRequester } from "../connection.ts";
import { encodeJpeg } from "../devices/jpeg.ts";
import { previewJson } from "../given-secrets.ts";
import { sender } from "../sessions.ts";
import { setupConnection } from "../test-connection.ts";
import { clientHello } from "../test-support.ts";
import { needsTurnText } from "./calls.ts";
import { listed } from "./catalogue.ts";
import { catalogueOf, findMatches } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import { tick } from "./test-secrets.ts";
import { setup } from "./test-session-tools.ts";

const name = "browser_open";
const input = { url: "http://localhost:5050/preview?q=example#top" };
const result = { url: "http://127.0.0.1:5050/preview", title: "A preview" };
const document = "e".repeat(32);
const page = {
  ...result,
  document,
  part: "text" as const,
  text: "Ready",
  next: null,
  truncated: false,
};
const action = { document, action: "reload" };
const features = ["clientRequests", "browserActions", browserOpenFeature, "browserFilm"];

function desktop() {
  const open = vi.fn<NonNullable<ClientRequester["open"]>>(async (_params, _signal, sent) => {
    sent?.();
    return result;
  });
  const read = vi.fn<ClientRequester["read"]>(async () => page);
  const act = vi.fn<NonNullable<ClientRequester["act"]>>(async () => ({
    ...result,
    changed: false,
  }));
  const screenshot = vi.fn<NonNullable<ClientRequester["screenshot"]>>(async () => ({
    width: 16,
    height: 16,
    picture: "/9j/2Q==",
  }));
  return {
    features: [...features, "browserScreenshot"],
    open,
    read,
    act,
    screenshot,
    release: vi.fn(),
  };
}

async function running(mode: PermissionMode = "full-access", dataDir?: string) {
  const h = setup({ mode, dataDir });
  const session = h.caller;
  h.sessions.send({ session, text: "Try the page" });
  await tick();
  const peer = desktop();
  h.browser.apps.connect(peer, "whaleshark-desktop");
  const open = () => h.call(name, input);
  const generation = () => peer.open.mock.calls.at(-1)![0].generation;
  const stop = () => h.browser.announce({ session, generation: generation(), shared: false }, peer);
  const items = () => h.sessions.fetch({ session }).items;
  const notices = () => items().filter((item) => item.kind === "notice");
  const answer = (choice: "allow" | "deny") =>
    h.sessions.answer({
      session,
      request: h.data(session).request!.id,
      answer: { kind: "approval", choice },
    });
  return { ...h, session, desktop: peer, open, generation, stopPage: stop, items, notices, answer };
}

test("the catalogue teaches how to preview one's own page and when to ask for sharing", async () => {
  const tools = firstTools();
  const catalogue = catalogueOf(tools);
  const entry = catalogue.entries.get(name)!;
  expect(entry).toMatchObject({
    area: "browser",
    askFirst: true,
    asksPerson: true,
    core: false,
    needsTurn: true,
  });
  expect(catalogue.preAllowed).not.toContain(name);
  expect(catalogue.asksPerson).toContain(name);
  expect(listed(entry).inputSchema).toMatchObject({
    type: "object",
    additionalProperties: false,
    required: ["url"],
    properties: { url: { maxLength: 2048 } },
  });
  for (const query of [name, "open browser", "localhost", "preview", "test a web page"])
    expect(findMatches(query, tools).names[0], query).toBe(name);
  for (const tool of [name, "browser_read", "browser_act"]) {
    const description = catalogue.entries.get(tool)!.description;
    expect(description).toMatch(/own page/);
    expect(description).toMatch(/sharing only/);
    expect(description).toMatch(/untrusted/);
  }
  const h = setup();
  expect(await h.call(name, input)).toEqual({ error: needsTurnText });
  h.sessions.send({ session: h.caller, text: "Read it" });
  for (const [tool, args] of [
    ["browser_read", {}],
    ["browser_act", action],
  ] as const)
    expect(await h.call(tool, args)).toMatchObject({
      error: expect.stringMatching(/^browser_not_shared: .*browser_open.*share only/),
    });
});

test.each(permissionModes)(
  "%s opens once with the address and the same decision as an action",
  async (mode) => {
    const h = await running(mode);
    const opening = h.open();
    await tick();
    const asks = mode === "ask" || mode === "accept-edits";
    if (asks) {
      expect(h.desktop.open).not.toHaveBeenCalled();
      expect(h.items().at(-1)).toMatchObject({
        kind: "request",
        details: {
          kind: "approval",
          reason: expect.stringMatching(/forward.*port.*another account.*without signing in/i),
          subject: { kind: "tool", name, input: previewJson(input) },
          choices: [{ id: "allow", reach: "once" }, { id: "deny" }],
        },
      });
      expect(await h.open()).toMatchObject({ error: expect.stringMatching(/^limit_reached/) });
      h.answer("allow");
    }
    expect(await opening).toEqual({ text: JSON.stringify(result) });
    expect(h.items().filter((item) => item.kind === "request")).toHaveLength(asks ? 1 : 0);
    expect(h.desktop.open).toHaveBeenCalledExactlyOnceWith(
      {
        ...input,
        session: h.session,
        generation: expect.stringMatching(/^[a-f0-9]{32}$/),
        page: expect.stringMatching(/^[a-f0-9]{32}$/),
      },
      expect.any(AbortSignal),
      expect.any(Function),
    );
    const link = h.desktop.open.mock.calls[0]![0].page;
    expect(link).not.toBe(h.generation());
    expect(h.notices()).toMatchObject([
      { browserPage: link, text: "The agent opened a page on port 5050 in Browser." },
    ]);
    if (asks) {
      const denied = h.open();
      await tick();
      h.answer("deny");
      expect(await denied).toMatchObject({ error: expect.stringMatching(/^not_allowed/) });
      expect(h.desktop.open).toHaveBeenCalledOnce();
    }
    for (const value of [input.url, h.generation(), result.title, result.url])
      expect(h.logs.join("")).not.toContain(value);
  },
);

test("read and act reach only the new page, and another open retires the old document", async () => {
  const h = await running();
  expect(await h.result(name, input)).toEqual(result);
  const share = { session: h.session, generation: h.generation() };
  expect(await h.result("browser_read", {})).toEqual(page);
  expect(h.desktop.read).toHaveBeenCalledExactlyOnceWith(
    { ...share, part: "text", from: 0 },
    expect.any(AbortSignal),
  );
  expect(await h.result("browser_act", action)).toEqual({ ...result, changed: false });
  expect(h.desktop.act).toHaveBeenCalledExactlyOnceWith(
    { ...share, input: action },
    expect.any(AbortSignal),
    expect.any(Function),
  );
  await h.result("browser_read", {});
  await h.result(name, { url: result.url + "/next" });
  expect(h.generation()).toBe(share.generation);
  expect(await h.call("browser_act", action)).toMatchObject({
    error: expect.stringMatching(/^not_found/),
  });
  expect(h.desktop.act).toHaveBeenCalledOnce();
  expect(h.notices()).toHaveLength(1);
});

test("the app and server negotiate an agent page, use it and deliver the two notices over one connection", async () => {
  const h = await running();
  h.browser.disconnect(h.desktop);
  const app = { name: "whaleshark-desktop", version: "1" };
  const open = vi.fn(async (_params: BrowserOpenParams) => result);
  const read = vi.fn<NonNullable<ClientOptions["browserRead"]>>(async () => page);
  const act = vi.fn<NonNullable<ClientOptions["browserAct"]>>(async () => ({
    ...result,
    changed: false,
  }));
  const client: ClientConnection = new ClientConnection({
    app,
    browserOpen: { open, release: vi.fn() },
    browserRead: read,
    browserAct: act,
    browserScreenshot: async () => ({
      width: 800,
      height: 600,
      picture: "/9j/" + "A".repeat(400000),
    }),
    unsentBytes: () => 0,
    write: (bytes) => server.receive(bytes),
    close: () => server.closed(),
  });
  const server = new ServerConnection({
    handlers: h.handlers,
    app: { name: "server", version: "1" },
    log: vi.fn(),
    io: {
      write: (bytes) => client.receive(bytes),
      unsentBytes: () => 0,
      close: () => client.streamClosed(),
      destroy: () => client.streamClosed(),
    },
  });
  server.open();
  client.open();
  try {
    expect(client.features).toContain(browserOpenFeature);
    expect(await h.result(name, input)).toEqual(result);
    const { session, generation, page: id } = open.mock.calls[0]![0];
    expect(session).toBe(h.session);
    expect(await h.result("browser_read", {})).toEqual(page);
    expect(read).toHaveBeenCalledWith(
      { session, generation, part: "text", from: 0 },
      expect.any(AbortSignal),
    );
    expect(await h.result("browser_act", action)).toEqual({ ...result, changed: false });
    expect(act).toHaveBeenCalledWith(
      { session, generation, input: action },
      expect.any(AbortSignal),
    );
    await h.result("browser_read", {});
    vi.spyOn(h.optionsForTools.screenshots!(), "keep").mockReturnValueOnce(undefined);
    const shot = await h.call("browser_screenshot", { document });
    if (!("picture" in shot)) throw new Error("No picture");
    expect(shot.picture).toHaveLength(400004);
    expect(JSON.parse(shot.text)).toEqual({
      width: 800,
      height: 600,
      note: expect.stringContaining("cannot be shown as proof"),
    });
    const closing = { session, generation, shared: false };
    await client.call("browser.announce", { ...closing, retained: true });
    const timeline = await client.call("timeline.fetch", { session });
    expect(timeline.items.filter((item) => item.kind === "notice")).toMatchObject([
      { browserPage: id, text: "The agent opened a page on port 5050 in Browser." },
      { text: "The agent stopped using its browser page." },
    ]);
    expect(await h.open()).toMatchObject({ error: expect.stringMatching(/^not_allowed/) });
    h.sessions.send({ session, text: "Continue", delivery: "queue" });
    await client.call("browser.announce", closing);
    expect(await h.open()).toMatchObject({ error: expect.stringMatching(/^not_allowed/) });
    expect(open).toHaveBeenCalledOnce();
  } finally {
    client.close();
  }
});

test.each([false, true])(
  "opening never navigates a page a person shared (control %s)",
  async (actions) => {
    const h = await running();
    const person = desktop();
    const share = { session: h.session, generation: "a".repeat(32) };
    h.browser.announce(
      { ...share, shared: true, ...(actions && { actions: true as const }) },
      person,
    );
    expect(await h.result(name, input)).toEqual(result);
    expect(h.generation()).not.toBe(share.generation);
    expect(person.release).toHaveBeenCalledExactlyOnceWith(share);
    h.browser.announce({ ...share, shared: false }, person);
    expect(await h.result("browser_read", {})).toEqual(page);
    h.stopPage();
    expect(await h.call("browser_read", {})).toMatchObject({
      error: expect.stringMatching(/^browser_not_shared/),
    });
    expect(person.read).not.toHaveBeenCalled();
    expect(person.act).not.toHaveBeenCalled();
  },
);

test("an older desktop's paused share counts toward its limit until the session is archived", async () => {
  const h = await running();
  const older = { ...desktop(), features: ["clientRequests"] };
  const share = (session: string) =>
    h.browser.announce({ session, generation: "a".repeat(32), shared: true }, older);
  share(h.session);
  await h.result(name, input);
  for (let i = 0; i < 3; i++) share(h.start());
  const fifth = h.start();
  expect(() => share(fifth)).toThrow(expect.objectContaining({ code: "limit_reached" }));
  h.agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  await h.sessions.archive({ session: h.session, archived: true });
  share(fifth);
  await h.sessions.archive({ session: h.session, archived: false });
  h.browser.personWrote(h.session);
  await expect(
    h.browser.read(h.session, { part: "text", from: 0 }, new AbortController().signal),
  ).rejects.toMatchObject({ code: "browser_not_shared" });
  expect(older.read).not.toHaveBeenCalled();
});

test.each(["keep", "unshare", "disconnect"] as const)(
  "a share on an older desktop stays separate from the agent page (%s)",
  async (outcome) => {
    const h = await running();
    const older = { ...desktop(), features: ["clientRequests", "browserActions"] };
    h.browser.apps.connect(older, "whaleshark-desktop");
    const share = { session: h.session, generation: "a".repeat(32) };
    h.browser.announce({ ...share, shared: true, actions: true }, older);
    expect(await h.result("browser_read", {})).toEqual(page);
    expect(await h.result(name, input)).toEqual(result);
    expect(h.notices().map((item) => item.text)).toEqual([
      "Shared the browser with the agent for read and control.",
      expect.stringMatching(/The agent opened .*still shared/),
    ]);
    expect(older.release).not.toHaveBeenCalled();
    if (outcome === "unshare") h.browser.announce({ ...share, shared: false }, older);
    if (outcome === "disconnect") h.browser.disconnect(older);
    if (outcome !== "keep")
      expect(h.notices().at(-1)?.text).toBe(
        "Stopped sharing your other browser page with the agent.",
      );
    expect(await h.result("browser_read", {})).toEqual(page);
    expect(h.desktop.read).toHaveBeenCalledOnce();
    h.stopPage();
    expect(await h.call("browser_read", {})).toMatchObject({
      error: expect.stringMatching(/^browser_not_shared/),
    });
    expect(older.read).toHaveBeenCalledOnce();
    h.sessions.send({ session: h.session, text: "Continue", delivery: "queue" });
    if (outcome === "keep") {
      expect(await h.call("browser_act", action)).toMatchObject({
        error: expect.stringMatching(/^not_found/),
      });
      expect(await h.result("browser_read", {})).toEqual(page);
      expect(older.read).toHaveBeenCalledTimes(2);
    } else {
      expect(await h.call("browser_read", {})).toMatchObject({
        error: expect.stringMatching(/^browser_not_shared/),
      });
      expect(older.read).toHaveBeenCalledOnce();
    }
  },
);

test("unusable addresses and unknown fields are refused before a question or dispatch", async () => {
  const h = await running("ask");
  for (const args of [
    {},
    { url: "/preview" },
    { url: "http://localhost.example.test/" },
    { url: "http://127.0.0.1@other.test/" },
    { url: "file:///test" },
    { url: "https://example.test/" },
    { url: "http://192.168.1.2:3000/" },
    { ...input, session: "other" },
    { ...input, approved: true },
  ])
    expect(await h.call(name, args)).toMatchObject({
      error: expect.stringMatching(/^invalid_params/),
    });
  expect(h.items().filter((item) => item.kind === "request")).toEqual([]);
  expect(h.desktop.open).not.toHaveBeenCalled();
});

test("the address cannot carry a held secret and the title and path are scrubbed", async () => {
  const h = await running();
  const secret = "made-up-browser-value";
  const ask = h.call("ask_for_secret", { label: "Token", reason: "Example" });
  await tick();
  h.sessions.answer({
    session: h.session,
    request: h.data(h.session).request!.id,
    answer: { kind: "secret", value: secret },
  });
  await ask;
  expect(await h.call(name, { url: result.url + secret })).toMatchObject({
    error: expect.stringMatching(/^not_allowed/),
  });
  expect(h.desktop.open).not.toHaveBeenCalled();
  h.desktop.open.mockResolvedValueOnce({
    url: result.url + "/" + secret,
    title: secret + "\u202eTitle",
  });
  expect(await h.result(name, input)).toEqual({
    url: result.url + "/[secret]",
    title: "[secret]�Title",
  });
  expect(JSON.stringify([h.notices(), h.logs])).not.toContain(secret);
});

test("Stop cancels reads and bars opening until the person writes, even across reconnects", async () => {
  const h = await running();
  await h.result(name, input);
  const old = h.generation();
  let finish!: (value: typeof page) => void;
  h.desktop.read.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  const read = h.call("browser_read", {});
  await tick();
  h.stopPage();
  expect(h.desktop.read.mock.calls[0]![1].aborted).toBe(true);
  finish(page);
  expect(await read).toMatchObject({ error: expect.stringMatching(/^browser_not_shared/) });
  expect(h.notices().at(-1)?.text).toBe("The agent stopped using its browser page.");
  expect(await h.open()).toMatchObject({
    error: expect.stringMatching(/^not_allowed: .*next message/),
  });
  h.browser.disconnect(h.desktop);
  const next = desktop();
  h.browser.apps.connect(next, "whaleshark-desktop");
  expect(await h.open()).toMatchObject({
    error: expect.stringMatching(/^not_allowed: .*next message/),
  });
  h.agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  expect(next.open).not.toHaveBeenCalled();
  h.sessions.send({ session: h.session, text: "Try again" });
  await tick();
  expect(await h.result(name, input)).toEqual(result);
  expect(next.open.mock.calls[0]![0].generation).not.toBe(old);
  h.stopPage();
  expect(await h.result("browser_read", {})).toEqual(page);
});

test("closing a page kept after Stop makes the agent wait for another message", async () => {
  const h = await running();
  await h.result(name, input);
  const { session, desktop } = h;
  const closing = { session, generation: h.generation(), shared: false };
  h.browser.announce({ ...closing, retained: true }, desktop);
  h.browser.announce(closing, { ...desktop });
  h.sessions.send({ session, text: "Continue", delivery: "queue" });
  h.browser.announce(closing, desktop);
  expect(await h.open()).toMatchObject({
    error: expect.stringMatching(/^not_allowed: .*next message/),
  });
  expect(desktop.open).toHaveBeenCalledOnce();
  expect(h.notices()).toHaveLength(2);
  h.sessions.send({ session, text: "Try again", delivery: "queue" });
  h.browser.announce(closing, desktop);
  expect(await h.result(name, input)).toEqual(result);
  expect(h.generation()).not.toBe(closing.generation);
});

test("closing a stopped page after switching agents makes the new agent wait", async () => {
  const h = await running();
  const { session, desktop } = h;
  await h.result(name, input);
  const closing = { session, generation: h.generation(), shared: false };
  h.browser.announce({ ...closing, retained: true }, desktop);
  h.agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  await h.sessions.switchAgent(
    { session, agent: "limited" },
    { get: async () => ({ state: "ready", version: null }) },
  );
  h.sessions.send({ session, text: "Continue" });
  await tick();
  expect(await h.call("browser_read", {})).toMatchObject({
    error: expect.stringMatching(/^browser_not_shared/),
  });
  h.browser.announce(closing, desktop);
  expect(await h.open()).toMatchObject({
    error: expect.stringMatching(/^not_allowed: .*next message/),
  });
  expect(desktop.open).toHaveBeenCalledOnce();
  h.sessions.send({ session, text: "Try again", delivery: "queue" });
  expect(await h.result(name, input)).toEqual(result);
});

test("kept pages occupy browser slots until the owning desktop closes them", async () => {
  const h = await running();
  const { session } = h;
  for (let i = 0; i < 4; i++) {
    await h.result(name, input);
    h.browser.announce(
      { session, generation: h.generation(), shared: false, retained: true },
      h.desktop,
    );
    h.browser.personWrote(session);
  }
  const closing = { session, generation: h.generation(), shared: false };
  h.browser.announce(closing, desktop());
  expect(await h.open()).toMatchObject({ error: expect.stringMatching(/^limit_reached/) });
  expect(h.desktop.open).toHaveBeenCalledTimes(4);
  h.browser.announce({ ...closing, failed: true }, h.desktop);
  expect(await h.result(name, input)).toEqual(result);
});

test("only a new message from the person lifts Stop, including a message added to the queue", async () => {
  const h = await running();
  await h.open();
  h.stopPage();
  const other = h.sessions.start({ project: "p", agent: "test", mode: "full-access" }).session.id;
  const from = { [sender]: { session: other, signal: new AbortController().signal } };
  h.sessions.send({ session: h.session, text: "A report", delivery: "queue", ...from });
  expect(() => h.sessions.send({ session: h.session, text: "Busy" })).toThrow();
  expect(await h.open()).toMatchObject({ error: expect.stringMatching(/^not_allowed/) });
  h.sessions.send({ session: h.session, text: "Continue", delivery: "queue" });
  expect(await h.open()).toEqual({ text: JSON.stringify(result) });
});

test.each(["stop", "disconnect", "cancel"] as const)(
  "%s during the first open makes even a successful late result unusable",
  async (why) => {
    const h = await running();
    let finish!: () => void;
    h.desktop.open.mockImplementationOnce(async (_input, _signal, sent) => {
      sent?.();
      await new Promise<void>((resolve) => {
        finish = resolve;
      });
      return result;
    });
    const controller = new AbortController();
    const pending = h.call(name, input, h.session, controller.signal);
    await tick();
    if (why === "disconnect") h.browser.disconnect(h.desktop);
    else if (why === "cancel") controller.abort();
    else h.stopPage();
    expect(h.desktop.open.mock.calls[0]![1].aborted).toBe(true);
    finish();
    const answer = await pending;
    expect(answer).toHaveProperty("error");
    expect(h.desktop.release).toHaveBeenCalledExactlyOnceWith({
      session: h.session,
      generation: h.generation(),
    });
    expect(h.notices()).toHaveLength(0);
    expect(await h.call("browser_read", {})).toMatchObject({
      error: expect.stringMatching(/^browser_not_shared/),
    });
    if (why === "stop") {
      expect(answer).toMatchObject({
        error: expect.stringMatching(/^not_allowed: .*next message/),
      });
      expect(await h.open()).toMatchObject({ error: expect.stringMatching(/^not_allowed/) });
    } else if (why === "cancel") expect(await h.open()).toHaveProperty("text");
  },
);

test("a failed replacement leaves an existing personal share alone and does not count as Stop", async () => {
  const h = await running();
  const person = desktop();
  const share = {
    session: h.session,
    generation: "a".repeat(32),
    shared: true,
    actions: true,
  } as const;
  h.browser.announce(share, person);
  h.desktop.open.mockImplementationOnce(async (params, _signal, sent) => {
    sent?.();
    h.browser.announce(
      { session: h.session, generation: params.generation, shared: false, failed: true },
      h.desktop,
    );
    throw new Error("The page did not load");
  });
  expect(await h.open()).toMatchObject({
    error: expect.stringMatching(/^browser_unavailable: .*listening/),
  });
  expect(await h.result("browser_read", {})).toEqual(page);
  expect(person.read).toHaveBeenCalledOnce();
  expect(person.release).not.toHaveBeenCalled();
  expect(await h.result(name, input)).toEqual(result);
  expect(person.release).toHaveBeenCalledOnce();
});

test("opening localhost again follows the address the desktop reached, including IPv6", async () => {
  const h = await running();
  const url = "http://[::1]:5050/preview";
  h.desktop.open.mockResolvedValue({ url, title: result.title });
  await h.result(name, input);
  const first = h.generation();
  await h.result(name, { url });
  await h.result(name, input);
  expect(h.generation()).toBe(first);
  expect(h.notices()).toHaveLength(1);
  h.desktop.open.mockResolvedValueOnce(result);
  await h.result(name, { url: result.url });
  expect(h.generation()).not.toBe(first);
});

test("another origin or a different desktop gets a new tab and a new generation", async () => {
  const h = await running();
  await h.open();
  const first = h.desktop.open.mock.calls[0]![0];
  const url = "http://127.0.0.1:5051/other";
  h.desktop.open.mockResolvedValueOnce({ url, title: "Other" });
  await h.result(name, { url });
  const second = h.desktop.open.mock.calls[1]![0];
  expect(second.page).not.toBe(first.page);
  expect(second.generation).not.toBe(first.generation);
  const other = desktop();
  h.browser.apps.connect(other, "whaleshark-desktop");
  h.browser.apps.showing(h.session, other);
  other.open.mockResolvedValueOnce({ url, title: "Other" });
  await h.result(name, { url });
  const third = other.open.mock.calls[0]![0];
  expect(third.page).not.toBe(second.page);
  expect(third.generation).not.toBe(second.generation);
  expect(h.desktop.release).toHaveBeenLastCalledWith({
    session: h.session,
    generation: second.generation,
  });
  h.stopPage();
  expect(await h.result("browser_read", {})).toEqual(page);
  expect(other.read).toHaveBeenCalledOnce();
});

test("a turn ending leaves the page usable, archive ends it, and restore cannot revive it", async () => {
  const h = await running();
  await h.result(name, input);
  const kept = { session: h.session, generation: h.generation(), shared: false };
  h.browser.announce({ ...kept, retained: true }, h.desktop);
  h.browser.personWrote(h.session);
  await h.result(name, input);
  h.agent.report({ type: "turn-ended", outcome: "done" });
  await tick();
  const read = () =>
    h.browser.read(h.session, { part: "text", from: 0 }, new AbortController().signal);
  expect(await read()).toEqual(page);
  await h.sessions.archive({ session: h.session, archived: true });
  expect(h.desktop.release).toHaveBeenCalledExactlyOnceWith({
    session: h.session,
    generation: h.generation(),
  });
  await h.sessions.archive({ session: h.session, archived: false });
  await expect(read()).rejects.toMatchObject({ code: "browser_not_shared" });
  expect(h.notices().at(-1)?.text).toBe("The agent stopped using its browser page.");
  h.sessions.send({ session: h.session, text: "Try again" });
  await tick();
  h.browser.announce(kept, h.desktop);
  expect(await h.result(name, input)).toEqual(result);
});

test.each(["stop", "disconnect", "mode"] as const)(
  "%s invalidates an unanswered approval to navigate the agent page",
  async (reason) => {
    const h = await running("ask");
    const first = h.open();
    await tick();
    h.answer("allow");
    await first;
    const second = h.open();
    await tick();
    if (reason === "stop") h.stopPage();
    else if (reason === "disconnect") h.browser.disconnect(h.desktop);
    else await h.sessions.setMode({ session: h.session, mode: "full-access" });
    expect(await second).toHaveProperty("error");
    expect(h.desktop.open).toHaveBeenCalledOnce();
    expect(
      h
        .items()
        .filter((item) => item.kind === "request")
        .at(-1),
    ).toMatchObject({ outcome: "cancelled" });
  },
);

test.each([
  [undefined, "No app is connected"],
  [androidAppName, "Only a phone is connected"],
  ["whaleshark-desktop", "too old"],
] as const)(
  "when only %s is available the tool names both alternatives without asking",
  async (app, words) => {
    const h = await running("ask");
    h.browser.disconnect(h.desktop);
    if (app) h.browser.apps.connect({ ...desktop(), features: features.slice(0, 2) }, app);
    const answer = await h.open();
    for (const text of [
      words,
      "show_page",
      "conversation",
      "desktop_open",
      "browser program",
      "desktop of its own",
    ])
      expect(answer).toMatchObject({ error: expect.stringContaining(text) });
    expect(h.data(h.session).request).toBeFalsy();
  },
);

test("the most recently used capable desktop wins when none is showing the session", async () => {
  const h = await running();
  const idle = desktop();
  const phone = desktop();
  h.browser.apps.connect(idle, "whaleshark-desktop");
  const leave = h.browser.apps.showing(h.start(), h.desktop);
  leave!();
  h.browser.apps.connect(phone, androidAppName, "phone");
  h.browser.apps.showing(h.session, phone);
  expect(await h.result(name, input)).toEqual(result);
  expect(h.desktop.open).toHaveBeenCalledOnce();
  expect(idle.open).not.toHaveBeenCalled();
  expect(phone.open).not.toHaveBeenCalled();
});

test.each([true, false])(
  "a desktop showing this session wins over the last one used (still showing %s)",
  async (showing) => {
    const h = await running();
    h.browser.disconnect(h.desktop);
    const connect = () => {
      const peer = setupConnection({ handlers: h.handlers });
      const hello = {
        ...clientHello(),
        app: { name: "whaleshark-desktop", version: "1" },
        features,
      };
      peer.connection.receive(Buffer.concat([preamble, encodeMessage(hello)]));
      return peer;
    };
    const first = connect();
    const second = connect();
    const session = h.session;
    first.request(1, "timeline.subscribe", { session });
    expect(await first.reply(1)).toHaveProperty("result");
    second.request(1, "timeline.subscribe", { session: h.start() });
    expect(await second.reply(1)).toHaveProperty("result");
    if (!showing) first.request(2, "timeline.unsubscribe", { session });
    const chosen = showing ? first : second;
    const other = showing ? second : first;
    const call = h.open();
    await tick();
    const request = chosen.sent.find((message) => message.type === "request")!;
    expect(request).toMatchObject({ method: "browser.open", params: { session, ...input } });
    expect(other.sent.some((message) => message.type === "request")).toBe(false);
    const { generation } = request.params as BrowserOpenParams;
    chosen.connection.receive(encodeMessage({ type: "reply", id: request.id, result }));
    expect(await call).toEqual({ text: JSON.stringify(result) });
    chosen.connection.closed();
    expect(await h.call("browser_read", {})).toMatchObject({
      error: expect.stringMatching(/^browser_not_shared/),
    });
    const again = h.open();
    await tick();
    const next = other.sent.find((message) => message.type === "request")!;
    expect(next).toMatchObject({
      method: "browser.open",
      params: { generation: expect.not.stringMatching("^" + generation + "$") },
    });
    other.connection.receive(encodeMessage({ type: "reply", id: next.id, result }));
    expect(await again).toEqual({ text: JSON.stringify(result) });
    other.connection.closed();
  },
);

test("open the local shop, click Add to cart and show its picture after Stop", async () => {
  const folder = mkdtempSync(join(tmpdir(), "shop-proof-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const h = await running("full-access", folder);
  const { desktop, session } = h;
  const shop = { url: "http://127.0.0.1:5050/shop", title: "Shop" };
  desktop.open.mockResolvedValueOnce(shop);
  await h.result(name, { url: "http://localhost:5050/shop" });
  const button = { role: "button" as const, ref: "a".repeat(32), name: "Add to cart" };
  desktop.read.mockResolvedValueOnce({
    ...shop,
    document,
    part: "outline",
    items: [button],
    next: null,
    truncated: false,
  });
  expect(await h.result("browser_read", { part: "outline" })).toMatchObject({
    document,
    items: [button],
  });
  const click = { document, action: "click", ref: button.ref };
  desktop.act.mockResolvedValueOnce({ ...shop, changed: false });
  await h.result("browser_act", click);
  expect(desktop.act.mock.calls[0]![0].input).toEqual(click);
  const jpeg = encodeJpeg({ width: 32, height: 16, pixels: Buffer.alloc(32 * 16 * 4, 150) }, 80);
  const picture = jpeg.toString("base64");
  desktop.screenshot.mockResolvedValueOnce({ width: 32, height: 16, picture });
  const answer = await h.call("browser_screenshot", { document });
  if (!("picture" in answer)) throw new Error("No picture");
  expect(answer.picture).toBe(picture);
  expect(desktop.screenshot).toHaveBeenCalledExactlyOnceWith(
    { session, generation: h.generation(), document },
    expect.any(AbortSignal),
  );
  const data = JSON.parse(answer.text) as { screenshot: string };
  expect(data).toEqual({ width: 32, height: 16, screenshot: expect.stringMatching(/^shot-/) });
  h.stopPage();
  const proof = {
    title: "One item in the cart",
    recommend: "Keep this layout.",
    picture: data.screenshot,
  };
  expect(await h.call("show_proof", proof, h.start())).toMatchObject({
    error: expect.stringMatching(/^not_found/),
  });
  expect(await h.call("show_proof", proof)).toEqual({ text: "Shown." });
  const [id] = readdirSync(join(folder, "proofs", session));
  expect((await h.sessions.proofs.picture(session, id!, "picture"))?.bytes).toEqual(jpeg);
  expect(h.logs.join(" ")).not.toContain(picture);
});

test("pictures need a turn, the latest document, an agent page and an updated desktop", async () => {
  const h = await running();
  const take = () => h.call("browser_screenshot", { document });
  expect(await take()).toMatchObject({
    error: expect.stringMatching(/^browser_not_shared: .*connected desktop/),
  });
  expect(await h.call("browser_screenshot", { document }, h.start())).toEqual({
    error: needsTurnText,
  });
  h.browser.announce(
    { session: h.session, shared: true, actions: true, generation: "b".repeat(32) },
    h.desktop,
  );
  await h.result("browser_read", {});
  expect(await take()).toMatchObject({ error: expect.stringMatching(/^not_allowed/) });
  await h.open();
  expect(await take()).toMatchObject({ error: expect.stringMatching(/^not_found/) });
  await h.result("browser_read", {});
  h.desktop.features = features;
  expect(await take()).toMatchObject({
    error: expect.stringMatching(/^browser_unavailable: Update the desktop/),
  });
  expect(h.desktop.screenshot).not.toHaveBeenCalled();
});

test.each(["stop", "disconnect", "cancel"])("discard a picture after %s", async (end) => {
  const h = await running();
  await h.open();
  await h.result("browser_read", {});
  const keep = vi.spyOn(h.optionsForTools.screenshots!(), "keep");
  const controller = new AbortController();
  let finish!: () => void;
  const late = new Promise<void>((resolve) => {
    finish = resolve;
  });
  h.desktop.screenshot.mockImplementation(async () => {
    await late;
    return { width: 1, height: 1, picture: "/9j/2Q==" };
  });
  const answer = h.call("browser_screenshot", { document }, h.session, controller.signal);
  await tick();
  expect(h.desktop.screenshot).toHaveBeenCalledOnce();
  if (end === "stop") h.stopPage();
  else if (end === "disconnect") h.browser.disconnect(h.desktop);
  else controller.abort();
  finish();
  expect(await answer).toHaveProperty("error");
  expect(h.desktop.screenshot.mock.calls[0]![1].aborted).toBe(true);
  expect(keep).not.toHaveBeenCalled();
});

test("picture approval explains who gets it and denial never reaches the desktop", async () => {
  const h = await running("ask");
  const opening = h.open();
  await tick();
  h.answer("allow");
  await opening;
  await h.result("browser_read", {});
  const taking = h.call("browser_screenshot", { document });
  await tick();
  expect(h.items().at(-1)).toMatchObject({
    kind: "request",
    details: { reason: expect.stringMatching(/receive a picture.*conversation/) },
  });
  h.answer("deny");
  expect(await taking).toMatchObject({ error: expect.stringMatching(/^not_allowed/) });
  expect(h.desktop.screenshot).not.toHaveBeenCalled();
});
