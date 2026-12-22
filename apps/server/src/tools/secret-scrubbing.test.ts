import {
  maxHoldReasonLength,
  maxItemBytes,
  maxPlanStepLength,
  sessionHoldSchema,
  timelineItemSchema,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { secretMark } from "../given-secrets.ts";
import { quote } from "../log.ts";
import { maxUncutEntryBytes } from "../raw-log.ts";
import { idleCloseMs, modeSwitchMs } from "../sessions.ts";
import { batchMs } from "../timeline.ts";
import { given, projectId, setup, tick, type Context } from "./test-secrets.ts";

const jsonForm = JSON.stringify(given).slice(1, -1);
const quoteForm = quote(given, Infinity).slice(1, -1);

const message = (text: string, key = "a") => ({
  type: "item-added" as const,
  key,
  content: { kind: "agent", author: "Test agent", model: null, text, streaming: true },
});
const tool = (output: string | null, key = "t") => ({
  type: "item-added" as const,
  key,
  content: {
    kind: "tool",
    tool: { kind: "command", command: "env", output, outputTruncated: false, exitCode: null },
    status: "running",
    duration: null,
  },
});

async function giving(context: Context, id: string, value: string) {
  const asking = await context.ask(id);
  context.answer(id, context.openRequest(id), { kind: "secret", value });
  await asking.result;
}

function held(context: Context, id: string): string {
  return [
    JSON.stringify(context.items(id)),
    context.dump(),
    context.published.join("\n"),
    context.raw.join("\n"),
    context.logs.join("\n"),
  ].join("\n");
}

function expectNoValue(text: string): void {
  for (const form of [given, jsonForm, quoteForm]) expect(text).not.toContain(form);
}

describe("a log line the server cuts", () => {
  const spread = "first-4c1f9e\nsecond-8b2d7a";
  const cases = [
    ["a value past the cut", (length: number) => "x".repeat(length - 8) + given],
    ["a value with a line break", () => `It said ${spread}`],
  ] as const;

  test.each(cases)("a refused mode is logged without %s", async (_name, text) => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, given);
    await giving(context, id, spread);
    context.report({ type: "mode-refused", mode: "auto", text: text(200) });
    const line = context.logs.find((each) => each.startsWith("Stopped offering"));
    expect(line).toMatch(/x{20}|It said \[secret\]/);
    expect(line).not.toMatch(/tok|first-|second-/);
  });

  test.each(cases)("a switch that fails late is logged without %s", async (_name, text) => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, given);
    await giving(context, id, spread);
    context.manual.switches = true;
    const switching = expect(
      context.sessions.setMode({ session: id, mode: "ask" }),
    ).rejects.toThrow("did not switch");
    context.clock.advance(modeSwitchMs);
    await switching;
    context.report({ type: "exited", code: 1, signal: null });
    context.pending[0]!.reject(new Error(text(256)));
    await tick();
    const line = context.logs.find((each) => each.startsWith("The late mode switch"));
    expect(line).toMatch(/x{20}|It said \[secret\]/);
    expect(line).not.toMatch(/tok|first-|second-/);
  });

  test("a dropped event is logged with a value replaced", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, given);
    context.last().options.drop(`an event ${given}`);
    expect(context.logs.at(-1)).toBe(`Dropped an event of session ${id}: an event ${secretMark}`);
  });
});

test("the label and the reason of a second request are cleaned before they are put on one line", async () => {
  const context = setup();
  const id = await context.started();
  await giving(context, id, "first-4c1f9e\nsecond-8b2d7a");
  const asking = await context.ask(id, {
    label: "Use first-4c1f9e\nsecond-8b2d7a\nhere",
    reason: "As first-4c1f9e\nsecond-8b2d7a",
  });
  expect(context.requests(id).at(-1)?.details).toMatchObject({
    kind: "secret",
    label: "Use [secret] here",
    reason: "As [secret]",
  });
  context.answer(id, context.openRequest(id), { kind: "secret", value: null });
  await asking.result;
});

describe("a given value", () => {
  test("is replaced in a message, a tool's output, a raw log line and a log line, in each form", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, given);
    const adapterSession = context.last();
    context.report(message(`I used ${given} for the registry`));
    context.report(tool(`TOKEN=${given}\n`));
    context.report({ type: "text-appended", key: "t", text: `{"token":"${jsonForm}"}\n` });
    adapterSession.options.rawLog(`{"type":"assistant","text":"${jsonForm}"} ${given}`);
    adapterSession.options.log(`The agent said ${quote(given)} and ${given}`);
    context.clock.advance(batchMs);
    context.report({ type: "turn-ended", outcome: "done" });
    expectNoValue(held(context, id));
    expect(context.items(id).find((item) => item.kind === "agent")).toMatchObject({
      text: `I used ${secretMark} for the registry`,
    });
    expect(context.items(id).find((item) => item.kind === "tool")).toMatchObject({
      tool: { output: `TOKEN=${secretMark}\n{"token":"${secretMark}"}\n` },
    });
    expect(context.raw.at(-1)).toBe(`{"type":"assistant","text":"${secretMark}"} ${secretMark}`);
    expect(context.logs.at(-1)).toBe(`The agent said "${secretMark}" and ${secretMark}`);
  });

  test("is found when it is split across two appended pieces, whether or not a batch was written between", async () => {
    for (const between of [false, true]) {
      const context = setup();
      const id = await context.started();
      await giving(context, id, given);
      const half = Math.floor(given.length / 2);
      context.report(message(`first ${given.slice(0, half)}`));
      context.report(tool(given.slice(0, half)));
      if (between) context.clock.advance(batchMs);
      context.report({ type: "text-appended", key: "a", text: `${given.slice(half)} last` });
      context.report({ type: "text-appended", key: "t", text: given.slice(half) });
      context.report({ type: "turn-ended", outcome: "done" });
      expect(context.items(id).find((item) => item.kind === "agent")).toMatchObject({
        text: `first ${secretMark} last`,
      });
      expect(context.items(id).find((item) => item.kind === "tool")).toMatchObject({
        tool: { output: secretMark },
      });
      expect(JSON.stringify(context.items(id))).not.toContain(given);
      expect(context.dump()).not.toContain(given);
    }
  });

  test("is replaced in an item that was written before it was given, from its next version", async () => {
    const context = setup();
    const id = await context.started();
    context.report(tool("starting\n"));
    context.clock.advance(batchMs);
    await giving(context, id, given);
    context.report({ type: "text-appended", key: "t", text: `TOKEN=${given}\n` });
    context.clock.advance(batchMs);
    context.report({ type: "text-appended", key: "t", text: `again ${given}\n` });
    context.report({ type: "turn-ended", outcome: "done" });
    expect(context.items(id).find((item) => item.kind === "tool")).toMatchObject({
      tool: { output: `starting\nTOKEN=${secretMark}\nagain ${secretMark}\n` },
    });
    expectNoValue(context.published.join("\n"));
  });

  test("is left alone before it is given, and in a session that was given nothing", async () => {
    const context = setup();
    const id = await context.started();
    context.report(message(`early ${given}`));
    context.clock.advance(batchMs);
    expect(JSON.stringify(context.items(id))).toContain(jsonForm);
    context.last().options.rawLog(`line ${given}`);
    expect(context.raw.at(-1)).toBe(`line ${given}`);
  });

  test("that is part of ordinary text is replaced there too, and a later batch does not grow the mark", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, "cret");
    context.report(message("secret"));
    for (const [piece, expected] of [
      [" one", " one"],
      [" two", " one two"],
      [" three", " one two three"],
    ] as const) {
      context.report({ type: "text-appended", key: "a", text: piece });
      context.clock.advance(batchMs);
      expect(context.items(id).find((item) => item.kind === "agent")).toMatchObject({
        text: `se${secretMark}${expected}`,
      });
    }
    context.report({ type: "turn-ended", outcome: "done" });
    expect(context.items(id).find((item) => item.kind === "agent")).toMatchObject({
      text: `se${secretMark} one two three`,
    });
  });
});

describe("a raw log line", () => {
  test("is scrubbed before it is cut, so a cut across the value leaves no part of it", async () => {
    const value = "tok-7f3k9q2m";
    const context = setup();
    const id = await context.started();
    await giving(context, id, value);
    const line = `${"a".repeat(maxUncutEntryBytes - 5)}${value}${"z".repeat(1000)}`;
    context.last().options.rawLog(line);
    const written = context.raw.at(-1) ?? "";
    expect(written.endsWith("…")).toBe(true);
    expect(written).not.toContain("tok-");
    expect(written).not.toContain("9q2m");
  });
});

describe("an item that the mark makes longer", () => {
  const short = "xyzw";

  test("a notice near 4,000 characters, a message near the limit and a secret request's label are cut or split, and stay valid", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, short);
    context.sessions.addNotice(id, short.repeat(1000));
    context.report({
      type: "item-added",
      key: "n",
      content: { kind: "notice", text: short.repeat(1000) },
    });
    context.report(message(short.repeat(Math.floor((maxItemBytes - 2000) / 4))));
    const asking = await context.ask(id, { label: short.repeat(25), reason: short.repeat(250) });
    context.clock.advance(batchMs);
    const items = context.items(id);
    expect(items.filter((item) => item.kind === "notice")).toHaveLength(2);
    expect(items.filter((item) => item.kind === "agent").length).toBeGreaterThan(1);
    for (const item of items) {
      expect(timelineItemSchema.safeParse(item).success, JSON.stringify(item).slice(0, 80)).toBe(
        true,
      );
      expect(Buffer.byteLength(JSON.stringify(item))).toBeLessThanOrEqual(maxItemBytes);
    }
    expect(JSON.stringify(items)).not.toContain(short);
    expect(context.published.join("\n")).not.toContain(`"${short}`);
    const secret = items.findLast((item) => item.kind === "request");
    expect(secret).toMatchObject({ details: { kind: "secret" } });
    context.answer(id, context.openRequest(id), { kind: "secret", value: null });
    await asking.result;
  });
});

describe("the hold's reason", () => {
  test("is scrubbed before another client can see it", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, given);
    context.sessions.setHold(id, { reason: `build ${given}`, until: context.clock.now() + 1000 });
    expect(context.data(id)?.hold?.reason).toBe(`build ${secretMark}`);
    expect(JSON.stringify(context.directory.get("session", id))).not.toContain(given);
  });

  test("is scrubbed before it is put on one line", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, "first\nsecond");
    const args = { reason: "build\tfirst\nsecond", minutes: 1 };
    await context.call(id, "keep_working", args).result;
    expect(context.data(id)?.hold?.reason).toBe(`build ${secretMark}`);
  });

  test("is cut to its length once the mark makes it longer", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, "xyzw");
    context.sessions.setHold(id, {
      reason: "xyzw".repeat(maxHoldReasonLength / 4),
      until: context.clock.now() + 1000,
    });
    const hold = context.data(id)?.hold;
    expect(sessionHoldSchema.safeParse(hold).success).toBe(true);
    expect(Array.from(hold?.reason ?? "")).toHaveLength(maxHoldReasonLength);
    expect(hold?.reason).not.toContain("xyzw");
  });
});

describe("the plan", () => {
  const plan = (...texts: string[]) => ({
    type: "plan" as const,
    steps: texts.map((text) => ({ text, state: "doing" as const })),
  });

  test("holds each step cleaned, in the store and in the directory", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, given);
    context.report(plan(`Log in with ${given}`, `Send {"token":"${jsonForm}"}`, "Read the code"));
    expect(context.data(id)?.plan?.map((step) => step.text)).toEqual([
      `Log in with ${secretMark}`,
      `Send {"token":"${secretMark}"}`,
      "Read the code",
    ]);
    expectNoValue(held(context, id));
    expectNoValue(JSON.stringify(context.data(id)));
  });

  test("is cleaned before a step is cut and put on one line", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, "first-line\nsecond-line");
    for (let before = maxPlanStepLength - 24; before <= maxPlanStepLength; before++) {
      const text = "x".repeat(before);
      context.report(plan(`${text}first-line\nsecond-line and more`));
      const step = context.data(id)?.plan?.[0]?.text ?? "";
      expect(Array.from(step).length).toBeLessThanOrEqual(maxPlanStepLength);
      expect(`${text}${secretMark} and more`.startsWith(step.replace(/…$/u, ""))).toBe(true);
    }
    expect(context.dump()).not.toContain("xf");
  });

  test("does not change when only the value in it does", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, given);
    await giving(context, id, "another-value");
    context.report(plan(`Use ${given}`));
    const { seq } = context.directory;
    context.report(plan("Use another-value"));
    expect(context.directory.seq).toBe(seq);
    context.report(plan("Use nothing"));
    expect(context.directory.seq).toBeGreaterThan(seq);
  });

  test("without a value stays as reported", async () => {
    const context = setup();
    const id = await context.started();
    const texts = ["Read the code", `Use ${given}`, "x".repeat(maxPlanStepLength)];
    context.report(plan(...texts));
    expect(context.data(id)?.plan?.map((step) => step.text)).toEqual(texts);
    await giving(context, id, "another-value");
    context.report(plan("Read the code", "Fix the bug"));
    expect(context.data(id)?.plan).toEqual(plan("Read the code", "Fix the bug").steps);
  });
});

describe("the suggested next message", () => {
  const suggest = (text: string) => ({ type: "prompt-suggestion" as const, text });

  test("is not shown when it holds a value, in the turn or after it", async () => {
    const context = setup({ promptSuggestions: true });
    const id = await context.started();
    await giving(context, id, given);
    context.report(suggest(`Publish with ${given}`));
    context.report({ type: "turn-ended", outcome: "done" });
    expect(context.data(id)?.suggestion).toBeUndefined();
    context.report(suggest("Run the tests"));
    expect(context.data(id)?.suggestion).toBe("Run the tests");
    context.report(suggest(`Publish with ${quoteForm}`));
    expect(context.data(id)?.suggestion).toBeUndefined();
  });
});

describe("the commands an agent lists", () => {
  test("are cleaned, also where the adapter cut a description", async () => {
    const context = setup({ capabilities: { commands: true } });
    const id = await context.started();
    await giving(context, id, given);
    context.report({
      type: "commands",
      commands: [
        { name: "publish", description: `Uses ${given}`, hint: `<${given}>` },
        { name: "check", description: `Uses ${given.slice(0, 8)}…`, hint: null },
      ],
    });
    expect(context.sessions.commands({ session: id }).commands).toEqual([
      { name: "publish", description: `Uses ${secretMark}`, hint: `<${secretMark}>` },
      { name: "check", description: "Uses …", hint: null },
    ]);
  });
});

describe("the text of a failure", () => {
  test.each(["refused", "failed"] as const)("is cleaned when a mode is %s", async (outcome) => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, given);
    context.manual.switches = true;
    const switching = context.sessions.setMode({ session: id, mode: "ask" });
    await tick();
    context.pending[0]?.settle({ outcome, text: `No mode for ${given}` });
    await expect(switching).rejects.toThrow(`No mode for ${secretMark}`);
  });

  test("is cleaned when the agent does not open", async () => {
    const context = setup({ variables: () => ({ env: { TOKEN: given }, secrets: [given] }) });
    context.failures.open = new Error(`Cannot start with ${given}`);
    const id = await context.started();
    await tick();
    expect(context.items(id).at(-1)).toMatchObject({
      kind: "turn-end",
      error: `Cannot start with ${secretMark}`,
    });
    expectNoValue(held(context, id));
  });
});

describe("the end of an adapter session", () => {
  test("drops its values, after the last versions of its turn were written scrubbed", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, given);
    const ended = context.last();
    context.report(message(`echo ${given}`));
    context.report({ type: "exited", code: 1, signal: null });
    expect(context.items(id).find((item) => item.kind === "agent")).toMatchObject({
      text: `echo ${secretMark}`,
    });
    ended.options.rawLog(`later ${given}`);
    expect(context.raw.at(-1)).toBe(`later ${given}`);
    context.sessions.send({ session: id, text: "again" });
    await tick();
    context.report(message(`second ${given}`, "b"));
    context.clock.advance(batchMs);
    expect(context.items(id).findLast((item) => item.kind === "agent")).toMatchObject({
      text: `second ${given}`,
    });
  });

  test("keeps them until the closing adapter session's close has ended, for its late lines", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, given);
    context.report({ type: "turn-ended", outcome: "done" });
    const closing = context.last();
    let release = () => {};
    context.gates.close = new Promise<void>((resolve) => (release = resolve));
    context.clock.advance(idleCloseMs);
    closing.options.rawLog(`late ${given}`);
    closing.options.log(`late ${given}`);
    expect(context.raw.at(-1)).toBe(`late ${secretMark}`);
    expect(context.logs.at(-1)).toBe(`late ${secretMark}`);
    release();
    await tick();
    closing.options.rawLog(`later ${given}`);
    expect(context.raw.at(-1)).toBe(`later ${given}`);
  });

  test("drops them when the agent could not be opened after it asked", async () => {
    const context = setup();
    let open = () => {};
    context.failures.hold = new Promise<void>((resolve) => (open = resolve));
    context.failures.open = new Error("No agent here");
    const { id } = context.sessions.start({
      project: projectId,
      agent: "test",
    }).session;
    context.sessions.send({ session: id, text: "go" });
    await tick();
    await giving(context, id, given);
    open();
    await tick();
    await tick();
    expect(context.data(id)?.state).toBe("error");
    delete context.failures.hold;
    delete context.failures.open;
    context.sessions.send({ session: id, text: "again" });
    await tick();
    context.report(message(`echo ${given}`));
    context.clock.advance(batchMs);
    expect(context.items(id).findLast((item) => item.kind === "agent")).toMatchObject({
      text: `echo ${given}`,
    });
  });
});
