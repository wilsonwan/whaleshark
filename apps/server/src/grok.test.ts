import { plainText } from "./clean-text.ts";
import { AcpModes } from "./acp-modes.ts";
import { expect, test, vi } from "vite-plus/test";
import { AcpOpening, advertised } from "./acp-opening.ts";
import { grok } from "./grok.ts";
import { TestClock } from "./test-sessions.ts";

const judge = () => grok.opening!.evidence("callback", "auto", () => {});
const event = {
  hookCallbackId: "callback",
  hookEventName: "session_start",
  sessionId: "s",
  permissionMode: "default",
};
const notification = (params: unknown, early = false) => ({
  type: "notification" as const,
  method: "_x.ai/hooks/event",
  params,
  early,
});
const reply = {
  type: "reply" as const,
  sessionId: "s",
  result: { modes: { currentModeId: "default" } },
};

const loaded = { ...event, source: "load" };
const freshReply = { ...reply, result: { ...reply.result, sessionId: "s" } };

test.each([
  ["full-access", { ...event, source: "new" }, reply, "mode-other"],
  ["full-access", { ...event, source: "new" }, freshReply, "mode-other"],
  ["full-access", loaded, freshReply, "mode-other"],
  ["full-access", event, reply, "mode-other"],
  ["full-access", { ...event, source: "other" }, reply, "mode-other"],
  ["full-access", { ...loaded, permissionMode: "auto" }, reply, "mode-other"],
  ["full-access", { ...loaded, permissionMode: "unknown" }, reply, "mode-other"],
  ["full-access", { ...loaded, hookCallbackId: "other" }, reply, "mismatch"],
  ["full-access", { ...loaded, sessionId: "other" }, reply, "mismatch"],
  ["auto", { ...loaded, permissionMode: "bypassPermissions" }, reply, "mode-other"],
  ["ask", loaded, reply, "mode-other"],
] as const)("%s refuses %j with %j for %s", (mode, params, result, reason) => {
  for (const inputs of [
    [result, notification(params)],
    [notification(params), result],
  ]) {
    const reasons: string[] = [];
    const check = grok.opening!.evidence(
      "callback",
      mode,
      () => {},
      (value) => reasons.push(value),
    );
    for (const input of inputs) {
      if (check(input) === "refused") break;
    }
    expect(reasons).toEqual([reason]);
  }
});

test.each(["auto", "full-access"] as const)(
  "%s admits a loaded default in either order",
  (mode) => {
    for (const inputs of [
      [reply, notification(loaded)],
      [notification(loaded), reply],
    ]) {
      const check = grok.opening!.evidence("callback", mode, () => {});
      expect(inputs.map(check)).toEqual(["waiting", "accepted"]);
    }
  },
);

test.each([0, 1, 2])("differing loaded starts are refused with the reply at index %i", (index) => {
  const reasons: string[] = [];
  const check = grok.opening!.evidence(
    "callback",
    "full-access",
    () => {},
    (reason) => reasons.push(reason),
  );
  const inputs: (typeof reply | ReturnType<typeof notification>)[] = [
    notification(loaded),
    notification({ ...loaded, permissionMode: "bypassPermissions" }),
  ];
  inputs.splice(index, 0, reply);
  for (const input of inputs) {
    if (check(input) === "refused") break;
  }
  expect(reasons).toEqual(["differing"]);
});

test("only confirmed auto and full access are allowed", () => {
  for (const mode of ["auto", "full-access"] as const) {
    expect(grok.modeAllowed!(mode, [], true)).toBe(true);
    expect(grok.modeAllowed!(mode, [], false)).toBe(false);
    expect(grok.modeAllowed!(mode, [])).toBe(false);
  }
  expect(grok.modeAllowed!("ask", [], true)).toBe(false);
});

test("an otherwise valid event received before the opening request is refused", () => {
  const opening = new AcpOpening(grok.opening!, new TestClock(), "auto");
  opening.begin(30000, () => {});
  opening.observe(notification({ ...event, hookCallbackId: opening.id }, true));
  opening.observe(reply);
  expect(opening.state).toBe("refused");
});

test.each([true, false])(
  "the deadline applies only while waiting, already confirmed %s",
  (confirmed) => {
    const clock = new TestClock();
    const opening = new AcpOpening(grok.opening!, clock, "auto");
    opening.begin(30000, () => {});
    opening.observe(reply);
    expect(opening.remaining).toBe(30000);
    const start = notification({ ...event, hookCallbackId: opening.id });
    if (confirmed) opening.observe(start);
    clock.jump(30001);
    expect(opening.remaining).toBe(0);
    opening.observe(start);
    expect(opening.state).toBe(confirmed ? "accepted" : "refused");
  },
);

test.each([null, [], { sessionId: "other" }])(
  "invalid opening reply %j cannot confirm a start",
  (result) => {
    const check = judge();
    expect(check(notification(event))).toBe("waiting");
    expect(check({ ...reply, result })).toBe("refused");
  },
);
test.each([
  null,
  { ...event, hookEventName: "session_end" },
  { ...event, sessionId: "" },
  { ...event, sessionId: 3 },
])("invalid start event %j is refused before the reply", (params) => {
  expect(judge()(notification(params))).toBe("refused");
});
test.each([{ sessionId: "other" }, { extra: true }])(
  "a repeated event must preserve %j",
  (change) => {
    const check = judge();
    expect(check(notification(event))).toBe("waiting");
    expect(check(notification(event))).toBe("waiting");
    expect(check(notification({ ...event, ...change }))).toBe("refused");
  },
);

const init = {
  authMethods: [{ id: "cached_token" }],
  _meta: { defaultAuthMethodId: "cached_token" },
  agentCapabilities: { _meta: { "x.ai/hooks": {} } },
};
test("a session opens with an API key that Grok says it uses", () => {
  const key = {
    ...init,
    authMethods: [{ id: "xai.api_key" }],
    _meta: { defaultAuthMethodId: "xai.api_key" },
  };
  expect(judge()({ type: "initialize", result: key })).toBe("waiting");
  expect(judge()({ type: "initialize", result: { ...key, authMethods: init.authMethods } })).toBe(
    "signed-out",
  );
});
test.each([null, { ...init, _meta: null }])(
  "missing initialization or authentication metadata %j means signed out",
  (result) => {
    expect(judge()({ type: "initialize", result })).toBe("signed-out");
  },
);
test.each([null, { _meta: null }, { _meta: { "x.ai/hooks": [] } }])(
  "invalid hook capabilities %j prevent opening",
  (agentCapabilities) => {
    expect(judge()({ type: "initialize", result: { ...init, agentCapabilities } })).toBe("refused");
  },
);
test.each([null, { authMethods: {} }, { authMethods: [null] }, { authMethods: [{ id: "other" }] }])(
  "authentication requires a listed matching method in %j",
  (result) => {
    expect(advertised(result, "cached_token")).toBe(false);
  },
);

test("a reply without any mode information refuses the opening", () => {
  const check = judge();
  expect(check({ ...reply, result: {} })).toBe("refused");
});
test.each([undefined, "other"])(
  "a reply with mode %s cannot select an offered default",
  (currentModeId) => {
    const check = judge();
    expect(check(notification(event))).toBe("waiting");
    expect(
      check({
        ...reply,
        result: { modes: { currentModeId, availableModes: [{ id: "default" }] } },
      }),
    ).toBe("refused");
  },
);
test.each([{ hookCallbackId: 7 }, { permissionMode: "" }])(
  "start fields must be valid ids %j",
  (change) => {
    const reasons: string[] = [];
    const check = grok.opening!.evidence(
      "callback",
      "auto",
      () => {},
      (reason) => reasons.push(reason),
    );
    expect(check(notification({ ...event, ...change }))).toBe("refused");
    expect(reasons).toEqual(["malformed"]);
  },
);
test("ordinary evidence cannot admit an unsupported requested policy", () => {
  const check = grok.opening!.evidence("callback", "ask", () => {});
  expect(check(notification(event))).toBe("refused");
});
test("the conversation mode alone cannot confirm opening policy", () => {
  const modes = new AcpModes(
    { ...grok, modeAllowed: () => true },
    "auto",
    new TestClock(),
    plainText,
  );
  expect(modes.open(reply.result, false)).toMatchObject({ outcome: "refused" });
  expect(modes.verified).toBe(false);
});

test.each(["plan", "other"])(
  "an opening update to %s without an offered default refuses the opening",
  (currentModeId) => {
    const modes = new AcpModes(grok, "auto", new TestClock(), plainText);
    modes.update({ sessionUpdate: "current_mode_update", currentModeId });
    expect(modes.open({ modes: { currentModeId: "default" } }, true)).toMatchObject({
      outcome: "refused",
    });
  },
);

test("the start deadline includes its last tick and each opening has its own callback", async () => {
  const clock = new TestClock();
  const ids = new Set<string>();
  for (const elapsed of [30000, 30001]) {
    const opening = new AcpOpening(grok.opening!, clock, "auto");
    expect(opening.id).toMatch(/^[a-f0-9]{48}$/u);
    ids.add(opening.id);
    expect(opening.metadata).toEqual({
      autoMode: false,
      yoloMode: false,
      "x.ai/hooks": { SessionStart: [{ hookCallbackIds: [opening.id] }] },
    });
    const expired = vi.fn();
    opening.begin(30000, expired);
    opening.observe({
      type: "reply",
      sessionId: "s",
      result: { modes: { currentModeId: "default" } },
    });
    clock.advance(elapsed);
    opening.observe({
      type: "notification",
      early: false,
      method: "_x.ai/hooks/event",
      params: {
        hookEventName: "session_start",
        sessionId: "s",
        hookCallbackId: opening.id,
        permissionMode: "default",
      },
    });
    await opening.wait();
    expect(opening.state).toBe(elapsed === 30000 ? "accepted" : "refused");
    expect(expired).toHaveBeenCalledTimes(Number(elapsed > 30000));
    expect(clock.pending).toBe(0);
  }
  expect(ids.size).toBe(2);
});
