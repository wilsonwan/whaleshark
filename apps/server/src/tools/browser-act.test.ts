import {
  BrowserReadError,
  permissionModes,
  type BrowserActParams,
  type BrowserReadResult,
  type PermissionMode,
} from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { questions } from "../fake-scripts.ts";
import { previewJson } from "../given-secrets.ts";
import { browserAct } from "./browser-act.ts";
import { browserResult } from "./browser-read.ts";
import { agentClosedText, endCalls, needsTurnText } from "./calls.ts";
import { encodedBytes, listed, maxSchemaBytes } from "./catalogue.ts";
import { catalogueOf, findMatches } from "./find-tools.ts";
import { firstTools } from "./first-tools.ts";
import { tick } from "./test-secrets.ts";
import { setup } from "./test-session-tools.ts";

const generation = "a".repeat(32);
const document = "b".repeat(32);
const ref = "c".repeat(32);
const input = { document, action: "type", ref, text: "private entry\u202e\u200b\n" };
const result = { url: "http://127.0.0.1/preview", title: "Private page", changed: false };
const page: Extract<BrowserReadResult, { part: "outline" }> = {
  part: "outline",
  document,
  items: [{ ref, name: "Private name", role: "textbox" }],
  next: null,
  truncated: false,
  url: result.url,
  title: result.title,
};
const name = "browser_act";
const features = ["clientRequests", "browserActions"];

async function shared(mode: PermissionMode = "ask") {
  const h = setup({ mode });
  const session = h.caller;
  h.sessions.send({ session, text: "start" });
  await tick();
  const act = vi.fn(async (_params: BrowserActParams, _signal: AbortSignal) => result);
  const read = vi.fn(async () => page);
  const peer = { features, read, act };
  const on = { session, generation, shared: true, actions: true as const };
  h.browser.announce(on, peer);
  expect(await h.call(name, input)).toMatchObject({ error: expect.stringMatching(/^not_found:/) });
  expect(await h.result("browser_read", { part: "outline" })).toEqual(page);
  const request = () => h.data(session).request!.id;
  const answer = (id: string, choice = "allow") =>
    h.sessions.answer({ session, request: id, answer: { kind: "approval", choice } });
  return { ...h, session, request, answer, act, read, peerDesktop: peer, on };
}

test("actions have a strict discoverable object schema and are never pre-allowed", async () => {
  const catalogue = catalogueOf(firstTools());
  expect(catalogue.preAllowed).not.toContain(name);
  expect(catalogue.entries.get(name)).toMatchObject({
    area: "browser",
    core: false,
    askFirst: true,
    needsTurn: true,
  });
  expect(findMatches(name, firstTools()).names[0]).toBe(name);
  expect(listed(browserAct).inputSchema).toMatchObject({
    type: "object",
    additionalProperties: false,
    required: ["document", "action"],
  });
  expect(encodedBytes(listed(browserAct).inputSchema)).toBeLessThanOrEqual(maxSchemaBytes);
  const { call, caller, sessions, browser } = setup();
  expect(await call(name, input)).toEqual({ error: needsTurnText });
  sessions.send({ session: caller, text: "start" });
  expect(await call(name, input)).toMatchObject({
    error: expect.stringMatching(/^browser_not_shared:/),
  });
  const read = vi.fn(async () => page);
  const peer = { features, read, act: vi.fn() };
  const on = { shared: true, generation, session: caller };
  expect(() =>
    browser.announce({ ...on, actions: true }, { ...peer, features: ["clientRequests"] }),
  ).toThrow();
  browser.announce(on, peer);
  expect(() => browser.announce({ ...on, actions: true }, peer)).toThrow();
  expect(await call(name, input)).toMatchObject({
    error: expect.stringMatching(/^browser_not_shared:/),
  });
  expect(await call("browser_read", { part: "outline" })).toMatchObject({
    error: expect.stringMatching(/^browser_not_shared:/),
  });
  expect(await call("browser_read", { part: "outline", from: 5001 })).toMatchObject({
    error: expect.stringMatching(/^invalid_params:/),
  });
  expect(read).not.toHaveBeenCalled();
  expect(peer.act).not.toHaveBeenCalled();
});

test.each(permissionModes)(
  "%s checks the current mode and sends only the exact action",
  async (mode) => {
    const h = await shared(mode);
    const pending = h.call(name, input);
    await tick();
    if (mode === "ask" || mode === "accept-edits") {
      const request = h.request();
      expect(h.act).not.toHaveBeenCalled();
      expect(h.sessions.fetch({ session: h.session }).items.at(-1)).toMatchObject({
        kind: "request",
        details: {
          kind: "approval",
          title: "Allow this browser action?",
          subject: { kind: "tool", name, input: previewJson(input) },
          choices: [
            { id: "allow", label: "Allow once", allows: true },
            { id: "deny", label: "Deny", allows: false },
          ],
        },
      });
      expect(previewJson(input)).toContain("\\u202e\\u200b");
      expect(
        await h.call("session_answer", { session: h.session, request, answers: null }),
      ).toMatchObject({ error: expect.stringMatching(/^not_allowed:/) });
      for (const tool of [name, "browser_read"])
        expect(await h.call(tool, tool === name ? input : {})).toMatchObject({
          error: expect.stringMatching(/^limit_reached:/),
        });
      h.clock.advance(16_000);
      h.answer(request);
      expect(() => h.answer(request)).toThrow();
    }
    expect(await pending).toEqual({ text: JSON.stringify(result) });
    expect(h.act).toHaveBeenCalledExactlyOnceWith(
      { session: h.session, generation, input },
      expect.any(AbortSignal),
    );
    if (mode === "ask" || mode === "accept-edits") {
      const repeated = h.call(name, input);
      await tick();
      h.answer(h.request(), "deny");
      expect(await repeated).toMatchObject({ error: expect.stringMatching(/^not_allowed:/) });
      expect(h.act).toHaveBeenCalledTimes(1);
    }
    for (const value of [
      generation,
      document,
      ref,
      "private entry",
      result.title,
      result.url,
      page.items[0]!.name,
    ])
      expect(h.logs.join("")).not.toContain(value);
  },
);

test.each(["unshare", "disconnect", "mode", "cancel", "revoke", "end"] as const)(
  "%s withdraws the decision without dispatch",
  async (how) => {
    const h = await shared();
    const controller = new AbortController();
    const pending = h.call(name, input, h.session, controller.signal);
    await tick();
    const request = h.request();
    if (how === "unshare") {
      h.browser.announce({ ...h.on, shared: false }, h.peerDesktop);
      h.browser.announce({ ...h.on, generation: "d".repeat(32) }, h.peerDesktop);
    } else if (how === "disconnect") h.browser.disconnect(h.peerDesktop);
    else if (how === "mode") await h.sessions.setMode({ session: h.session, mode: "full-access" });
    else if (how === "cancel") controller.abort();
    else if (how === "revoke") endCalls(h.grant(h.session), agentClosedText);
    else h.agent.report({ type: "turn-ended", outcome: "done" });
    expect(await pending).toHaveProperty("error");
    expect(() => h.answer(request)).toThrow();
    expect(
      h.sessions.fetch({ session: h.session }).items.find((item) => item.id === request),
    ).toMatchObject({ outcome: "cancelled" });
    expect(h.act).not.toHaveBeenCalled();
  },
);

test("unsupported enforcement, oversize preview and the open request limit fail closed", async () => {
  const h = await shared();
  const rejected = async (value: object, code: string) => {
    expect(await h.call(name, value)).toMatchObject({
      error: expect.stringMatching("^" + code + ":"),
    });
  };
  await rejected({ ...input, text: "\u{e0100}".repeat(2000) }, "too_large");
  await rejected({ ...input, approved: true }, "invalid_params");
  for (let i = 0; i < 16; i++)
    h.agent.report({ type: "request", key: String(i), details: { kind: "question", questions } });
  await rejected(input, "limit_reached");
  h.sessions.conversation().modes.narrow("test", "ask", "Unavailable");
  await rejected(input, "not_allowed");
  expect(h.act).not.toHaveBeenCalled();
});

test.each([false, true])(
  "a secret supplied during approval (%s) cannot reach the pane",
  async (during) => {
    const h = await shared();
    const secret = "made-up-value";
    const ask = h.call("ask_for_secret", { label: "Example", reason: "Test" });
    await tick();
    const request = h.request();
    const action = () => h.call(name, { ...input, text: secret });
    const pending = during ? action() : undefined;
    await tick();
    h.sessions.answer({ session: h.session, request, answer: { kind: "secret", value: secret } });
    await ask;
    if (during) h.answer(h.request());
    expect(await (pending ?? action())).toMatchObject({
      error: expect.stringMatching(/^not_allowed:/),
    });
    expect(h.act).not.toHaveBeenCalled();
    expect(h.logs.join("")).not.toContain(secret);
  },
);

test("a lost reply reports uncertainty and is never retried", async () => {
  const h = await shared("full-access");
  h.act.mockRejectedValueOnce(new BrowserReadError("timed_out"));
  expect(await h.call(name, input)).toMatchObject({
    error: expect.stringMatching(/^timed_out: .*may have taken effect/),
  });
  expect(h.act).toHaveBeenCalledTimes(1);
});

test("scrubbing an outline keeps only whole items and advances by the number returned", () => {
  const text = browserResult(
    {
      ...page,
      items: Array.from({ length: 64 }, () => ({ ...page.items[0]!, name: "xy".repeat(50) })),
    },
    12,
    {
      scrub: (value) => value.replaceAll("xy", "[secret]"),
      heldTail: () => 0,
    },
  );
  const parsed = JSON.parse(text) as typeof page;
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(8192);
  expect(parsed.items.length).toBeGreaterThan(0);
  expect(parsed.items.length).toBeLessThan(64);
  expect(parsed.items[0]?.name).not.toContain("xy");
  expect(parsed.next).toBe(12 + parsed.items.length);
  expect(parsed.truncated).toBe(true);
});
