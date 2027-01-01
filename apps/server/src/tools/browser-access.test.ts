import { expect, test, vi } from "vite-plus/test";
import { ToolCalls } from "./calls.ts";
import { withoutBrowser } from "./endpoint.ts";
import { setup } from "./test-session-tools.ts";

test("computer and project switches are local, negotiated and resolved by the session’s project", async () => {
  const older = setup();
  const h = setup({ features: ["agent-browser-access"] });
  const disabled = h.optionsForTools.browserDisabled!;
  const other = h.sessions.start({ project: "other", agent: "test" }).session.id;
  expect(disabled(h.caller)).toBeUndefined();
  for (const [id, method, params] of [
    [1, "settings.update", { agentBrowserAccess: false }],
    [2, "projects.setChoices", { project: "p", agentBrowserAccess: true }],
  ] as const) {
    older.peer.request(id, method, params);
    expect(await older.peer.reply(id)).toMatchObject({ error: { code: "unsupported" } });
    h.peer.request(id, method, params);
    expect(await h.peer.reply(id)).toMatchObject({ result: {} });
  }
  expect(disabled(other)).toBe("computer");
  expect(disabled(h.caller)).toBeUndefined();
  h.peer.request(3, "projects.setChoices", { project: "p", agentBrowserAccess: null });
  expect(await h.peer.reply(3)).toMatchObject({ result: {} });
  expect(disabled(h.caller)).toBe("computer");
  h.peer.request(4, "projects.setChoices", { project: "p", agentBrowserAccess: false });
  expect(await h.peer.reply(4)).toMatchObject({ result: {} });
  expect(disabled(h.caller)).toBe("folder");
  h.db
    .prepare(
      "INSERT INTO worktrees VALUES ('shop', 'p', NULL, '/repo', '/shop', '/shop', 'cart', '{}', 'head', 'creating', 0, NULL, NULL)",
    )
    .run();
  const tree = h.sessions.start(
    { project: "p", agent: "test" },
    {
      id: "shop",
      branch: "cart",
      state: "ready",
      folder: "/shop",
      sessionFolder: "/shop",
      repository: "/repo",
    },
  ).session.id;
  expect(disabled(tree)).toBe("folder");
});

test("a manual share cannot enable discovery, a stale browser tool or browser recording", async () => {
  const h = setup();
  const read = vi.fn();
  h.browser.announce(
    { session: h.caller, generation: "a".repeat(32), shared: true, actions: true },
    {
      features: ["clientRequests", "browserActions"],
      read,
      act: vi.fn(),
    },
  );
  const grant = h.grant(h.caller);
  grant.browserDisabled = "folder";
  const catalogue = withoutBrowser(h.optionsForTools.catalogue);
  const calls = new ToolCalls({ ...h.optionsForTools, catalogue, log: vi.fn() });
  const load = vi.fn();
  const call = (name: string, args: object) =>
    calls.call(grant, { name, args, signal: new AbortController().signal, load });
  await call("find_tools", { query: "browser" });
  for (const name of [
    "browser_read",
    "browser_open",
    "browser_act",
    "browser_screenshot",
    "record_start",
  ]) {
    if (name !== "record_start") {
      expect(catalogue.entries.has(name)).toBe(false);
      expect(load.mock.calls.flat(2)).not.toContain(name);
    }
    expect(await call(name, name === "record_start" ? { browser: true } : {})).toMatchObject({
      error: expect.stringMatching(
        /^not_allowed: Agent browser access.*folder.*settings.*next starts.*HTTP/,
      ),
    });
  }
  const recording = catalogue.entries.get("record_start")!;
  expect(recording.input.safeParse({}).success).toBe(true);
  expect(recording.input.safeParse({ browser: true }).success).toBe(false);
  expect(read).not.toHaveBeenCalled();
  expect(h.data(h.caller).request).toBeFalsy();
});
