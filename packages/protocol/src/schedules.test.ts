import { expect, test } from "vite-plus/test";
import { encodeMessage } from "./messages.ts";
import { methods } from "./methods.ts";
import { scheduleRunSchema, scheduleSchema, weekdays } from "./schedules.ts";
import { itemContentSchema } from "./timeline.ts";

const id = "a".repeat(22);
const daily = {
  kind: "daily",
  days: [...weekdays],
  times: Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0") + ":00"),
  zone: "Europe/London",
};
const trigger = { kind: "time", time: daily };
const target = {
  kind: "new",
  project: "p",
  agent: "test",
  model: "large",
  thinkingLevel: "low",
  mode: "ask",
  worktree: {
    base: { kind: "remote", remote: "origin", branch: "main", fetch: true },
    hint: "🐋".repeat(500),
  },
};
const input = { name: "🐋".repeat(60), prompt: "🐋".repeat(8000), enabled: true, trigger, target };
const create = methods["schedules.create"].params;

test("schedule fields are bounded in code points and inherited start choices stay intact", () => {
  expect(create.parse(input)).toEqual(input);
  for (const bad of [
    { name: "" },
    { name: input.name + "a" },
    { name: "x\n" },
    { name: "x\u007f" },
    { prompt: "" },
    { prompt: " \t" },
    { prompt: input.prompt + "a" },
    { trigger: { kind: "hook", time: daily } },
    ...[
      { model: undefined },
      { agent: "!" },
      { project: "p".repeat(201) },
      { mode: "other" },
      { worktree: { ...target.worktree, branch: "fixed" } },
      { worktree: { ...target.worktree, hint: target.worktree.hint + "a" } },
    ].map((change) => ({ target: { ...target, ...change } })),
  ]) {
    expect(create.safeParse({ ...input, ...bad }).success).toBe(false);
  }
  expect(
    create.parse({ ...input, createdBy: { kind: "agent", session: "s" }, modeCap: "ask" }),
  ).toEqual(input);
  expect(methods["schedules.update"].params.safeParse({ id }).success).toBe(false);
  expect(methods["schedules.update"].params.safeParse({ id, ifUpdatedAt: 1 }).success).toBe(false);
});

test("a message for a session that exists waits, joins the turn or starts afresh", () => {
  const into = (delivery?: unknown) =>
    create.safeParse({ ...input, target: { kind: "self", session: "s", delivery } });
  for (const delivery of ["queue", "steer", "fresh"])
    expect(into(delivery).data?.target).toEqual({ kind: "self", session: "s", delivery });
  expect(into().data?.target).toEqual({ kind: "self", session: "s" });
  for (const delivery of ["now", "start", null]) expect(into(delivery).success).toBe(false);
});

test("time choices have exact bounds and the minimum gap wraps around a week", () => {
  const accepts = (time: unknown) =>
    create.safeParse({ ...input, trigger: { kind: "time", time } }).success;
  for (const minutes of [14, 15, 15.5, 10080, 10081])
    expect(accepts({ kind: "every", minutes })).toBe([15, 10080].includes(minutes));
  for (const at of [-1, 0, 0.5, Number.MAX_SAFE_INTEGER, 2 ** 53])
    expect(accepts({ kind: "once", at })).toBe(at === 0 || at === Number.MAX_SAFE_INTEGER);
  for (const invalid of [
    { times: [] },
    { times: [...daily.times, "23:30"] },
    { times: ["09:00", "09:00"] },
    { times: ["9:00"] },
    { times: ["23:60"] },
    { times: ["24:00"] },
    { times: ["08:14", "08:00"] },
    { times: ["23:46", "00:00"], days: ["sun", "mon"] },
    { days: [] },
    { days: [...weekdays, "sun"] },
    { days: ["mon", "mon"] },
    { days: ["monday"] },
    { zone: "" },
    { zone: "x".repeat(65) },
    { zone: "+01:30" },
  ])
    expect(accepts({ ...daily, ...invalid })).toBe(false);
  expect(accepts({ ...daily, times: ["23:45", "00:00"], zone: "a".repeat(64) })).toBe(true);
  expect(accepts({ ...daily, times: ["23:59", "00:00"], days: ["mon", "fri"] })).toBe(true);
});

test("only server items can carry short schedule origins", () => {
  const message = {
    kind: "user",
    text: "go",
    automatic: "schedule",
    automaticId: "a_-1".repeat(16),
  };
  expect(itemContentSchema.parse(message)).toEqual(message);
  for (const automaticId of ["", "😄", "a.b", "a".repeat(65)])
    expect(itemContentSchema.safeParse({ ...message, automaticId }).success).toBe(false);
  expect(
    methods["sessions.send"].params.parse({ ...message, session: "s", from: { session: "other" } }),
  ).toEqual({ session: "s", text: "go" });
});

test("the largest escaped replies fit the method budgets", () => {
  const max = Number.MAX_SAFE_INTEGER;
  const reason = "\u0001".repeat(500);
  const schedule = {
    ...input,
    id,
    prompt: "\u0001".repeat(8000),
    createdBy: { kind: "agent", session: "a".repeat(36) },
    modeCap: "full-access",
    nextDueAt: max,
    createdAt: max,
    updatedAt: max,
    disabledReason: reason,
  };
  const run = {
    id,
    schedule: id,
    dueAt: max,
    startedAt: max,
    endedAt: max,
    outcome: "interrupted",
    session: "b".repeat(36),
    reason,
    manual: false,
  };
  const size = (result: unknown) =>
    new TextEncoder().encode(JSON.stringify({ type: "reply", id: max, result })).length;
  expect(size(methods["schedules.get"].result.parse({ schedule }))).toBeLessThan(65536);
  expect(size(methods["schedules.runNow"].result.parse({ run }))).toBeLessThan(4096);
  const page = { runs: Array.from({ length: 200 }, () => run), more: false };
  expect(size(methods["schedules.runs"].result.parse(page))).toBeLessThan(1024 ** 2);
  const script = "\u0001".repeat(16384);
  const largest = {
    ...input,
    prompt: schedule.prompt,
    trigger: { kind: "time", time: { ...daily, zone: "Z".repeat(64) } },
    target: {
      ...target,
      project: "\u0001".repeat(200),
      agent: "a".repeat(64),
      model: "m".repeat(100),
      thinkingLevel: "t".repeat(32),
      mode: "full-access",
      worktree: {
        base: {
          ...target.worktree.base,
          remote: '"'.repeat(255),
          branch: '"'.repeat(255),
          fetch: false,
        },
        hint: "\u0001".repeat(500),
      },
    },
  };
  const checked = {
    ...schedule,
    ...largest,
    check: { script, approved: false, sha256: "a".repeat(64) },
  };
  const extended = {
    ...run,
    outcome: "failed",
    stage: "check",
    checkMs: max,
    checkExit: "\u0001".repeat(32),
    output: "\u0001".repeat(2048),
    outputCut: false,
  };
  for (const method of ["schedules.create", "schedules.update"] as const) {
    const params = methods[method].params.parse({ ...largest, id, script });
    expect(encodeMessage({ type: "request", id: max, method, params }).length).toBeLessThan(
      192 * 1024,
    );
  }
  const reply = (result: Record<string, unknown>) =>
    encodeMessage({ type: "reply", id: max, result }).length;
  expect(reply(methods["schedules.get"].result.parse({ schedule: checked }))).toBeLessThan(
    192 * 1024,
  );
  expect(reply(methods["schedules.runNow"].result.parse({ run: extended }))).toBeLessThan(
    20 * 1024,
  );
  expect(
    reply(
      methods["schedules.runs"].result.parse({ runs: page.runs.map(() => extended), more: false }),
    ),
  ).toBeLessThan(4 * 1024 ** 2);
  for (const bad of [
    { output: extended.output + "x" },
    { output: "🐋".repeat(512) + "x" },
    { output: "🐋".repeat(513) },
    { checkExit: "x".repeat(33) },
    { checkExit: 0.5 },
    { checkMs: -1 },
    { checkMs: max + 1 },
    { stage: "other" },
  ])
    expect(scheduleRunSchema.safeParse({ ...extended, ...bad }).success).toBe(false);
  expect(
    scheduleRunSchema.parse({
      ...extended,
      output: "🐋".repeat(512),
      outcome: "no-work",
      checkExit: 1,
    }).output,
  ).toBe("🐋".repeat(512));
  expect(scheduleRunSchema.safeParse({ ...run, reason: reason + "x" }).success).toBe(false);
  expect(scheduleSchema.safeParse({ ...schedule, disabledReason: reason + "x" }).success).toBe(
    false,
  );
  for (const bad of ["a".repeat(21), id + "x", "!".repeat(22)])
    expect(scheduleRunSchema.safeParse({ ...run, id: bad }).success).toBe(false);
  for (const limit of [0, 1, 200, 201])
    expect(methods["schedules.runs"].params.safeParse({ id, limit }).success).toBe(
      limit === 1 || limit === 200,
    );
});

test("scripts preserve scalar values and approval is a separate, exact request", () => {
  const update = methods["schedules.update"].params;
  for (const script of [null, " ", "a\r\nb", "🐋".repeat(16384)]) {
    expect(create.parse({ ...input, script, check: { approved: true } })).toEqual({
      ...input,
      script,
    });
    expect(update.parse({ id, script })).toEqual({ id, script });
  }
  for (const script of ["", "\0", "x\ud800", "\udfff", "🐋".repeat(16385)]) {
    expect(create.safeParse({ ...input, script }).success).toBe(false);
    expect(update.safeParse({ id, script }).success).toBe(false);
  }
  const scriptSha256 = "ab".repeat(32);
  const approval = { id, approveScript: true, scriptSha256 };
  expect(update.parse(approval)).toEqual(approval);
  for (const extra of [
    { approveScript: false },
    { approveScript: undefined },
    { scriptSha256: undefined },
    { scriptSha256: scriptSha256.toUpperCase() },
    { scriptSha256: scriptSha256.slice(1) },
    { scriptSha256: scriptSha256 + "0" },
    { script: "x" },
    { script: null },
    { name: "Morning" },
    { enabled: false },
  ])
    expect(update.safeParse({ ...approval, ...extra }).success).toBe(false);
  for (const extra of [{ approveScript: true }, { scriptSha256 }])
    expect(update.safeParse({ id, ...extra, enabled: true }).success).toBe(false);
});
