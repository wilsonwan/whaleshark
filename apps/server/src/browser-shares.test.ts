import { expect, test, vi } from "vite-plus/test";
import type { BrowserReadResult } from "@whaleshark/protocol";
import type { ClientRequester } from "./connection.ts";
import { BrowserShares } from "./browser-shares.ts";
import { MethodError } from "./method-error.ts";
import { TestClock } from "./test-sessions.ts";
import { setup } from "./tools/test-session-tools.ts";

const page: BrowserReadResult = {
  part: "text",
  url: "",
  title: "",
  text: "shared",
  next: null,
  truncated: false,
};
const generation = "a".repeat(32);
const on = { session: "one", generation, shared: true };
const off = { ...on, shared: false };
const input = { part: "text", from: 0 } as const;
const signal = new AbortController().signal;
function desktop(read: ClientRequester["read"] = async () => page): ClientRequester {
  return { features: ["clientRequests"], read };
}

function setupShares() {
  const clock = new TestClock();
  const addNotice = vi.fn();
  const browser = new BrowserShares(
    {
      check(id) {
        if (id === "missing") throw new MethodError("not_found", id);
      },
      isArchived: (id) => id === "archived",
      addNotice,
    },
    clock,
  );
  return { browser, clock, addNotice };
}

test("announcements require a negotiated connection and a live session", () => {
  const { browser, addNotice } = setupShares();
  const peer = desktop();
  expect(() => browser.announce(on)).toThrow(expect.objectContaining({ code: "unsupported" }));
  expect(() => browser.announce(on, { ...peer, features: [] })).toThrow(
    expect.objectContaining({ code: "unsupported" }),
  );
  for (const [session, code] of [
    ["missing", "not_found"],
    ["archived", "session_archived"],
  ] as const)
    expect(() => browser.announce({ ...on, session }, peer)).toThrow(
      expect.objectContaining({ code }),
    );
  expect(addNotice).not.toHaveBeenCalled();
});

test("one owner per session and four sessions per connection, with idempotent starts and stops", async () => {
  const { browser, addNotice } = setupShares();
  const first = desktop();
  const second = desktop();
  browser.announce(off, first);
  for (const session of ["one", "two", "three", "four"])
    browser.announce({ ...on, session }, first);
  browser.announce(on, first);
  expect(() => browser.announce(on, second)).toThrow(expect.objectContaining({ code: "conflict" }));
  expect(() => browser.announce({ ...on, session: "five" }, first)).toThrow(
    expect.objectContaining({ code: "limit_reached" }),
  );
  browser.announce({ ...on, session: "five" }, second);
  browser.announce(off, second);
  browser.announce({ ...off, generation: "b".repeat(32) }, first);
  expect(addNotice).toHaveBeenCalledTimes(5);
  expect(await browser.read("one", input, signal)).toEqual(page);
  browser.announce(off, first);
  browser.announce(off, first);
  expect(addNotice).toHaveBeenCalledTimes(6);
  browser.announce({ ...on, session: "six" }, first);
  browser.disconnect(first);
  expect(await browser.read("five", input, signal)).toEqual(page);
  await expect(browser.read("six", input, signal)).rejects.toMatchObject({
    code: "browser_not_shared",
  });
});

test("only real transitions count toward ten notices in a rolling minute", () => {
  const { browser, clock, addNotice } = setupShares();
  const peer = desktop();
  browser.announce(on, peer);
  clock.advance(1);
  for (let i = 0; i < 6; i++) {
    browser.announce(on, peer);
    browser.announce(off, peer);
  }
  expect(addNotice).toHaveBeenCalledTimes(10);
  clock.advance(59_999);
  browser.announce(on, peer);
  browser.announce(off, peer);
  expect(addNotice).toHaveBeenCalledTimes(11);
  clock.advance(60_000);
  expect(clock.pending).toBe(0);
});

test("an opening reserves one of the four browsers even while it waits for approval", async () => {
  const { browser } = setupShares();
  const url = "http://127.0.0.1:5050/";
  const peer = {
    ...desktop(),
    features: ["clientRequests", "browserActions", "browserOpen"],
    open: vi.fn(async () => ({ url, title: "Preview" })),
    act: vi.fn(),
  };
  browser.apps.connect(peer, "whaleshark-desktop");
  for (const session of ["one", "two", "three"]) browser.announce({ ...on, session }, peer);
  let allow!: () => void;
  const approval = new Promise<void>((resolve) => {
    allow = resolve;
  });
  const approve = vi.fn(() => approval);
  const open = (session: string) => browser.open(session, url, signal, approve, vi.fn(), vi.fn());
  const fourth = open("four");
  expect(peer.open).not.toHaveBeenCalled();
  await expect(open("five")).rejects.toMatchObject({ code: "limit_reached" });
  expect(approve).toHaveBeenCalledOnce();
  expect(() => browser.announce({ ...on, session: "five" }, peer)).toThrow(
    expect.objectContaining({ code: "limit_reached" }),
  );
  allow();
  await fourth;
  await expect(open("five")).rejects.toMatchObject({ code: "limit_reached" });
  await open("four");
  browser.announce(off, peer);
  await open("five");
  expect(peer.open).toHaveBeenCalledTimes(3);
  browser.close();
});

test("a new agent page always has room for both notices within the rolling limit", async () => {
  const { browser, clock, addNotice } = setupShares();
  const url = "http://127.0.0.1:5050/";
  const peer = {
    ...desktop(),
    features: ["clientRequests", "browserActions", "browserOpen"],
    open: vi.fn(async () => ({ url, title: "Preview" })),
    act: vi.fn(),
  };
  browser.apps.connect(peer, "whaleshark-desktop");
  for (let n = 0; n < 4; n++) {
    browser.announce(on, peer);
    browser.announce(off, peer);
  }
  const open = () => browser.open("one", url, signal, async () => {}, vi.fn(), vi.fn());
  await open();
  browser.withdraw("one");
  expect(addNotice).toHaveBeenCalledTimes(10);
  expect(addNotice.mock.calls[8]![1]).toContain("The agent opened");
  expect(addNotice.mock.calls[9]![1]).toContain("The agent stopped");
  await expect(open()).rejects.toMatchObject({ code: "limit_reached" });
  expect(peer.open).toHaveBeenCalledOnce();
  clock.advance(60_000);
  await open();
  expect(peer.open).toHaveBeenCalledTimes(2);
  browser.close();
});

test.each(["withdraw", "disconnect", "close"] as const)(
  "%s cancels once and never delivers an old result",
  async (action) => {
    const { browser, clock } = setupShares();
    let resolve!: (value: BrowserReadResult) => void;
    const wait = new Promise<BrowserReadResult>((done) => {
      resolve = done;
    });
    const read = vi.fn<ClientRequester["read"]>(() => wait);
    const peer = desktop(read);
    browser.announce(on, peer);
    const pending = browser.read("one", input, signal);
    await expect(browser.read("one", input, signal)).rejects.toMatchObject({
      code: "limit_reached",
    });
    expect(read).toHaveBeenCalledTimes(1);
    if (action === "withdraw") browser.announce(off, peer);
    if (action === "disconnect") browser.disconnect(peer);
    if (action === "close") {
      browser.close();
      expect(clock.pending).toBe(0);
      expect(() => browser.announce(on, peer)).toThrow(
        expect.objectContaining({ code: "browser_unavailable" }),
      );
    } else browser.announce({ ...on, generation: "b".repeat(32) }, desktop());
    expect(read.mock.calls[0]![1].aborted).toBe(true);
    resolve(page);
    await expect(pending).rejects.toMatchObject({
      code: action === "withdraw" ? "browser_not_shared" : "browser_unavailable",
    });
  },
);

test("committed archive and agent replacement revoke before any later turn", async () => {
  const { sessions, browser, caller } = setup();
  const peer = desktop();
  const announce = () => browser.announce({ ...on, session: caller }, peer);
  announce();
  const archiving = sessions.archive({ session: caller, archived: true });
  await expect(browser.read(caller, input, signal)).rejects.toMatchObject({
    code: "browser_not_shared",
  });
  await archiving;
  await sessions.archive({ session: caller, archived: false });
  await expect(browser.read(caller, input, signal)).rejects.toMatchObject({
    code: "browser_not_shared",
  });
  announce();
  await sessions.switchAgent(
    { session: caller, agent: "limited" },
    { get: async () => ({ state: "ready", version: null }) },
  );
  await expect(browser.read(caller, input, signal)).rejects.toMatchObject({
    code: "browser_not_shared",
  });
});

test("a mode change preserves an older text-only share", async () => {
  const { sessions, browser, caller } = setup();
  browser.announce({ ...on, session: caller }, desktop());
  await sessions.setMode({ session: caller, mode: "ask" });
  expect(await browser.read(caller, input, signal)).toEqual(page);
});

test("the router rechecks the caller after the desktop replies before accepting a result", async () => {
  const { browser } = setupShares();
  const document = "d".repeat(32);
  let allowed = true;
  const peer = {
    features: ["clientRequests", "browserActions"],
    read: async () => ({ ...page, document }),
    act: async () => {
      allowed = false;
      return { url: page.url, title: page.title, changed: false };
    },
  };
  browser.announce({ ...on, actions: true }, peer);
  await browser.read(on.session, input, signal);
  await expect(
    browser.act(
      on.session,
      { document, action: "reload" },
      signal,
      async () => {},
      () => {
        if (!allowed) throw new Error("permission changed");
      },
      () => {},
    ),
  ).rejects.toThrow("permission changed");
});
