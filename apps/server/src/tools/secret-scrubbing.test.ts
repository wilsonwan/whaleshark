import {
  maxHoldReasonLength,
  maxItemBytes,
  sessionHoldSchema,
  timelineItemSchema,
} from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { secretMark } from "../given-secrets.ts";
import { quote } from "../log.ts";
import { maxUncutEntryBytes } from "../raw-log.ts";
import { idleCloseMs } from "../sessions.ts";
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

/** Everything the server stored, published, logged or wrote to its raw log. */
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
  const short = "abcd";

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

  test("is cut to its length once the mark makes it longer", async () => {
    const context = setup();
    const id = await context.started();
    await giving(context, id, "abcd");
    context.sessions.setHold(id, {
      reason: "abcd".repeat(maxHoldReasonLength / 4),
      until: context.clock.now() + 1000,
    });
    const hold = context.data(id)?.hold;
    expect(sessionHoldSchema.safeParse(hold).success).toBe(true);
    expect(Array.from(hold?.reason ?? "")).toHaveLength(maxHoldReasonLength);
    expect(hold?.reason).not.toContain("abcd");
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
