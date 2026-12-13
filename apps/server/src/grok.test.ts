import { expect, test } from "vite-plus/test";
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
