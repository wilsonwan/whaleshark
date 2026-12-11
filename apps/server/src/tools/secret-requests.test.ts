import { itemContentSchema } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { maxGivenSecrets } from "../given-secrets.ts";
import { MethodError } from "../method-error.ts";
import { maxOpenRequests } from "../requests.ts";
import { idleCloseMs, stopTimeoutMs } from "../sessions.ts";
import { TestClock } from "../test-sessions.ts";
import {
  agentClosedText,
  needsTurnText,
  stoppingText,
  turnEndedText,
  turnStoppedText,
  type CallResult,
} from "./calls.ts";
import { maxResultBytes } from "./catalogue.ts";
import {
  secretOpenText,
  secretRefusedText,
  tooManyOpenRequestsText,
  tooManySecretsText,
} from "./ask-for-secret.ts";
import { given, label, reason, setup, tick, type Context } from "./test-secrets.ts";

const approval = {
  kind: "approval",
  title: "Run a command",
  reason: null,
  subject: { kind: "command", command: "make" },
  choices: [
    { id: "yes", label: "Allow", allows: true },
    { id: "no", label: "Deny", allows: false },
  ],
};

const asSecret = (value: string | null) => ({ kind: "secret", value });

const noValue = (text: string) => {
  expect(text).not.toContain(given);
  expect(text).not.toContain(label);
  expect(text).not.toContain(reason);
};

function message(text: string) {
  return { kind: "agent", author: "Test agent", model: null, text, streaming: true };
}

function wholeLog(context: Context): string {
  return [...context.logs, ...context.raw].join("\n");
}

describe("raising a secret request", () => {
  test("adds an open request to the turn and shows the session needs-you with it", async () => {
    const context = setup();
    const id = await context.started();
    await context.ask(id, { label: "Registry\ttoken\u0007", reason });
    expect(context.requests(id)).toHaveLength(1);
    expect(context.requests(id)[0]).toMatchObject({
      outcome: "open",
      details: { kind: "secret", label: "Registry token ", reason },
    });
    expect(context.data(id)).toMatchObject({
      state: "needs-you",
      request: { kind: "secret", id: context.openRequest(id) },
    });
  });

  test("takes a label alone, and keeps the reason null", async () => {
    const context = setup();
    const id = await context.started();
    await context.ask(id, { label });
    expect(context.requests(id)[0]).toMatchObject({ details: { reason: null } });
  });

  test("logs one line when it opens and one when it closes, naming the kind and the id", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    const request = context.openRequest(id);
    context.answer(id, request, asSecret(given));
    await asking.result;
    expect(context.logs.filter((line) => line.includes("the secret"))).toEqual([
      `Opened the secret ${request} in session ${id}`,
      `Closed the secret ${request} in session ${id} as answered`,
    ]);
    noValue(wholeLog(context));
  });

  test("a call with no running turn gets the tool error for it, and raises nothing", async () => {
    const context = setup();
    const id = await context.started();
    context.report({ type: "turn-ended", outcome: "done" });
    const { result } = context.call(id, "ask_for_secret", { label });
    expect(await result).toEqual({ error: needsTurnText });
    expect(context.requests(id)).toEqual([]);
  });

  test("a call while the turn is being stopped gets the turn-stopped error, and raises nothing", async () => {
    const context = setup();
    const id = await context.started();
    const stopping = context.sessions.stop({ session: id });
    const asking = await context.ask(id);
    expect(await asking.result).toEqual({ error: turnStoppedText });
    expect(context.requests(id)).toEqual([]);
    context.report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
  });

  test("a call that was cancelled before it ran raises nothing", async () => {
    const context = setup();
    const id = await context.started();
    const controller = new AbortController();
    controller.abort();
    context.call(id, "ask_for_secret", { label }, controller);
    await tick();
    expect(context.requests(id)).toEqual([]);
    expect(context.data(id)?.state).toBe("working");
  });

  test("a secret request from the agent's adapter is dropped, as before", async () => {
    const context = setup();
    const id = await context.started();
    context.report({
      type: "request",
      key: "s",
      details: { kind: "secret", label, reason: null },
    });
    expect(context.requests(id)).toEqual([]);
    expect(context.data(id)?.state).toBe("error");
  });
});

describe("answering a secret request", () => {
  test("hands the value exactly as given to the waiting call as its only text, and to nothing else", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    context.answer(id, context.openRequest(id), asSecret(given));
    expect(await asking.result).toEqual({ text: given });
    await tick();
    expect(context.last().answers).toEqual([]);
    expect(context.logs.some((line) => line.startsWith("Cannot hand the answer"))).toBe(false);
    expect(context.data(id)).toMatchObject({ state: "working", request: null });
  });

  test("an approval's answer, by contrast, does reach the adapter", async () => {
    const context = setup();
    const id = await context.started();
    context.report({ type: "request", key: "k", details: approval });
    context.answer(id, context.openRequest(id), { kind: "approval", choice: "yes" });
    await tick();
    expect(context.last().answers).toHaveLength(1);
  });

  test("a value of exactly 8,192 bytes is returned whole", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    const value = `é${"x".repeat(maxResultBytes - 2)}`;
    expect(Buffer.byteLength(value)).toBe(maxResultBytes);
    context.answer(id, context.openRequest(id), asSecret(value));
    expect(await asking.result).toEqual({ text: value });
  });

  test("closes the item as answered with no field that holds a value, and stores the value nowhere", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    const request = context.openRequest(id);
    context.answer(id, request, asSecret(given));
    await asking.result;
    const [item] = context.requests(id);
    expect(Object.keys(item ?? {}).sort()).toEqual(
      ["details", "id", "kind", "outcome", "request", "rev", "seq", "time"].sort(),
    );
    expect(item).toMatchObject({ outcome: "answered" });
    expect(itemContentSchema.safeParse(item).success).toBe(true);
    expect(context.dump()).not.toContain(given);
    expect(context.published.join("\n")).not.toContain(given);
    expect(wholeLog(context)).not.toContain(given);
  });

  test("a refusal closes the item as dismissed, and the call gets a tool error that says so", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    context.answer(id, context.openRequest(id), asSecret(null));
    expect(await asking.result).toEqual({ error: secretRefusedText });
    expect(context.requests(id)[0]).toMatchObject({ outcome: "dismissed" });
    expect(context.data(id)).toMatchObject({ state: "working", request: null });
    noValue(wholeLog(context));
  });

  test("an approval's answer to a secret request is invalid, and the request stays open", async () => {
    const context = setup();
    const id = await context.started();
    await context.ask(id);
    const request = context.openRequest(id);
    expect(() => context.answer(id, request, { kind: "approval", choice: "yes" })).toThrow(
      expect.objectContaining({ code: "invalid_params" }),
    );
    expect(context.requests(id)[0]).toMatchObject({ outcome: "open" });
    expect(context.data(id)?.state).toBe("needs-you");
  });

  test("a secret answer to an approval is invalid, the error holds no part of the value, and the approval stays open", async () => {
    const context = setup();
    const id = await context.started();
    context.report({ type: "request", key: "k", details: approval });
    const request = context.openRequest(id);
    let thrown: unknown;
    try {
      context.answer(id, request, asSecret(given));
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(MethodError);
    expect(thrown).toMatchObject({ code: "invalid_params" });
    expect((thrown as MethodError).message).not.toContain(given.slice(0, 4));
    expect(context.requests(id)[0]).toMatchObject({ outcome: "open" });
    expect(context.logs.join("\n")).not.toContain(given.slice(0, 4));
  });

  test("the first of two answers wins, the second gets request_closed, and the call gets one value", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    const request = context.openRequest(id);
    context.answer(id, request, asSecret(given));
    expect(() => context.answer(id, request, asSecret("another-value"))).toThrow(
      expect.objectContaining({ code: "request_closed" }),
    );
    expect(await asking.result).toEqual({ text: given });
    expect(context.requests(id)).toHaveLength(1);
    context.report({ type: "item-added", key: "a", content: message("another-value") });
    context.report({ type: "turn-ended", outcome: "done" });
    expect(JSON.stringify(context.items(id))).toContain("another-value");
  });
});

describe("a secret request and an approval at once", () => {
  test("the session names the older, and answering either leaves the other open", async () => {
    const context = setup();
    const id = await context.started();
    context.report({ type: "request", key: "k", details: approval });
    const approvalId = context.openRequest(id);
    const asking = await context.ask(id);
    const secretId = context.openRequest(id);
    expect(context.data(id)?.request).toMatchObject({ kind: "approval", id: approvalId });

    context.answer(id, approvalId, { kind: "approval", choice: "yes" });
    expect(context.data(id)).toMatchObject({
      state: "needs-you",
      request: { kind: "secret", id: secretId },
    });
    context.answer(id, secretId, asSecret(given));
    expect(await asking.result).toEqual({ text: given });
    expect(context.data(id)).toMatchObject({ state: "working", request: null });
  });

  test("answering the secret request first leaves the approval open and named", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    const secretId = context.openRequest(id);
    context.report({ type: "request", key: "k", details: approval });
    const approvalId = context.requests(id).find((item) => item.details.kind === "approval")
      ?.request as string;
    expect(context.data(id)?.request).toMatchObject({ kind: "secret", id: secretId });
    context.answer(id, secretId, asSecret(given));
    await asking.result;
    expect(context.data(id)).toMatchObject({
      state: "needs-you",
      request: { kind: "approval", id: approvalId },
    });
    expect(context.requests(id).find((item) => item.request === approvalId)).toMatchObject({
      outcome: "open",
    });
  });
});

describe("the limits", () => {
  test("a second call while a secret request is open gets a tool error, and the first stays open", async () => {
    const context = setup();
    const id = await context.started();
    const first = await context.ask(id);
    const second = await context.ask(id, { label: "Another" });
    expect(await second.result).toEqual({ error: secretOpenText });
    expect(context.requests(id)).toHaveLength(1);
    expect(context.requests(id)[0]).toMatchObject({ outcome: "open" });
    context.answer(id, context.openRequest(id), asSecret(given));
    expect(await first.result).toEqual({ text: given });
  });

  test("a call may ask again once the earlier request ended", async () => {
    const context = setup();
    const id = await context.started();
    const first = await context.ask(id);
    context.answer(id, context.openRequest(id), asSecret(null));
    await first.result;
    const second = await context.ask(id);
    expect(context.requests(id)).toHaveLength(2);
    context.answer(id, context.openRequest(id), asSecret(given));
    expect(await second.result).toEqual({ text: given });
  });

  test(`the ${maxGivenSecrets + 1}th secret of an adapter session is refused, and a new adapter session may ask again`, async () => {
    const context = setup();
    const id = await context.started();
    for (let index = 0; index < maxGivenSecrets; index++) {
      const asking = await context.ask(id);
      context.answer(id, context.openRequest(id), asSecret(`value-${index}-${given}`));
      expect(await asking.result).toEqual({ text: `value-${index}-${given}` });
    }
    const ninth = await context.ask(id);
    expect(await ninth.result).toEqual({ error: tooManySecretsText });
    expect(context.requests(id)).toHaveLength(maxGivenSecrets);
    expect(context.data(id)?.state).toBe("working");

    context.report({ type: "exited", code: 0, signal: null });
    context.sessions.send({ session: id, text: "again" });
    await tick();
    const again = await context.ask(id);
    expect(context.requests(id)).toHaveLength(maxGivenSecrets + 1);
    context.answer(id, context.openRequest(id), asSecret("a-new-value"));
    expect(await again.result).toEqual({ text: "a-new-value" });
  });

  test("a refused request is not counted among the secrets given", async () => {
    const context = setup();
    const id = await context.started();
    for (let index = 0; index < maxGivenSecrets + 2; index++) {
      const asking = await context.ask(id);
      context.answer(id, context.openRequest(id), asSecret(null));
      expect(await asking.result).toEqual({ error: secretRefusedText });
    }
    expect(context.requests(id)).toHaveLength(maxGivenSecrets + 2);
  });

  test(`with ${maxOpenRequests} requests open, a call gets a tool error and the turn goes on`, async () => {
    const context = setup();
    const id = await context.started();
    for (let index = 0; index < maxOpenRequests; index++) {
      context.report({ type: "request", key: `k${index}`, details: approval });
    }
    const asking = await context.ask(id);
    expect(await asking.result).toEqual({ error: tooManyOpenRequestsText });
    expect(context.requests(id)).toHaveLength(maxOpenRequests);
    expect(context.data(id)?.state).toBe("needs-you");
    expect(context.items(id).some((item) => item.kind === "turn-end")).toBe(false);
    expect(context.last().interrupts).toBe(0);
    expect(context.logs).toContain(
      `Refused a secret request of session ${id}: ${maxOpenRequests} requests are open already`,
    );
  });

  test(`with ${maxOpenRequests - 1} requests open, a call raises the last one allowed`, async () => {
    const context = setup();
    const id = await context.started();
    for (let index = 0; index < maxOpenRequests - 1; index++) {
      context.report({ type: "request", key: `k${index}`, details: approval });
    }
    const asking = await context.ask(id);
    expect(context.requests(id)).toHaveLength(maxOpenRequests);
    context.answer(id, context.openRequest(id), asSecret(given));
    expect(await asking.result).toEqual({ text: given });
  });
});

describe("how it ends", () => {
  const closed = (context: Context, id: string) => context.requests(id).at(-1)?.outcome;

  test("the agent cancels the call: the request is cancelled as a withdrawal and the session works again", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    expect(context.data(id)?.state).toBe("needs-you");
    asking.cancel();
    expect(closed(context, id)).toBe("cancelled");
    expect(context.data(id)).toMatchObject({ state: "working", request: null });
    expect(context.items(id).some((item) => item.kind === "turn-end")).toBe(false);
    expect(context.logs.filter((line) => line.includes("the secret"))).toHaveLength(2);
    noValue(wholeLog(context));
  });

  test.each([
    ["done", { type: "turn-ended", outcome: "done" }, turnEndedText],
    ["failed", { type: "turn-ended", outcome: "failed", error: "Broke" }, turnEndedText],
  ] as const)(
    "the turn ends as %s: the request is cancelled and the call gets the turn-ended error",
    async (_, event, text) => {
      const context = setup();
      const id = await context.started();
      const asking = await context.ask(id);
      context.report(event);
      expect(await asking.result).toEqual({ error: text });
      expect(closed(context, id)).toBe("cancelled");
      noValue(wholeLog(context));
    },
  );

  test("the turn is stopped: the request is cancelled, and the call gets the turn-stopped error", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    const request = context.openRequest(id);
    const stopping = context.sessions.stop({ session: id });
    expect(closed(context, id)).toBe("cancelled");
    context.report({ type: "turn-ended", outcome: "interrupted" });
    await stopping;
    expect(await asking.result).toEqual({ error: turnStoppedText });
    expect(() => context.answer(id, request, asSecret(given))).toThrow(
      expect.objectContaining({ code: "request_closed" }),
    );
    noValue(wholeLog(context));
  });

  test("the agent's process exits: the token is revoked, the request is cancelled and the call gets the agent-closed error", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    context.report({ type: "exited", code: 1, signal: null });
    expect(await asking.result).toEqual({ error: agentClosedText });
    expect(closed(context, id)).toBe("cancelled");
    expect(context.tokens.ofSession(id)).toBeUndefined();
    expect(context.data(id)?.request).toBeNull();
  });

  test("a stop that closes an agent which does not end its turn cancels the request and ends the call", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    const stopping = context.sessions.stop({ session: id });
    context.clock.advance(stopTimeoutMs);
    await stopping;
    expect(closed(context, id)).toBe("cancelled");
    expect(await asking.result).toEqual({ error: agentClosedText });
  });

  test.each([
    ["the tools stop first", true],
    ["the sessions close first", false],
  ])(
    "the server stops, and %s: the request stays open, and the next start cancels it as interrupted",
    async (_, toolsFirst) => {
      const clock = new TestClock();
      const first = setup({ clock });
      const id = await first.started();
      const asking = await first.ask(id);
      const request = first.openRequest(id);
      if (toolsFirst) first.stopTools();
      await first.sessions.close();
      if (!toolsFirst) first.stopTools();
      expect(await asking.result).toEqual({ error: toolsFirst ? stoppingText : agentClosedText });
      expect(closed(first, id)).toBe("open");
      expect(first.data(id)).toMatchObject({ state: "needs-you", request: { id: request } });

      const again = setup({ db: first.db, clock });
      expect(again.data(id)?.state).toBe("stopped");
      expect(again.requests(id)[0]).toMatchObject({ outcome: "cancelled" });
      expect(again.items(id).at(-1)).toMatchObject({ kind: "turn-end", outcome: "interrupted" });
      expect(again.data(id)?.request).toBeNull();
    },
  );

  test("an answer after the request was cancelled gets request_closed, and its value is not held", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    const request = context.openRequest(id);
    asking.cancel();
    expect(() => context.answer(id, request, asSecret(given))).toThrow(
      expect.objectContaining({ code: "request_closed" }),
    );
    context.report({ type: "item-added", key: "a", content: message(`echo ${given}`) });
    context.report({ type: "turn-ended", outcome: "done" });
    expect(context.items(id).find((item) => item.kind === "agent")).toMatchObject({
      text: `echo ${given}`,
    });
  });

  test("a secret answered cannot be answered again after the turn ended", async () => {
    const context = setup();
    const id = await context.started();
    await context.ask(id);
    const request = context.openRequest(id);
    context.report({ type: "turn-ended", outcome: "done" });
    expect(() => context.answer(id, request, asSecret(given))).toThrow(
      expect.objectContaining({ code: "request_closed" }),
    );
  });

  test("an idle close of an agent whose turn ended leaves no request behind", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    context.answer(id, context.openRequest(id), asSecret(given));
    await asking.result;
    context.report({ type: "turn-ended", outcome: "done" });
    context.clock.advance(idleCloseMs);
    await tick();
    expect(context.tokens.ofSession(id)).toBeUndefined();
    expect(context.data(id)?.request).toBeNull();
  });
});

describe("what the call returns", () => {
  test("is only a result's text, and the tool's logged line holds no value", async () => {
    const context = setup();
    const id = await context.started();
    const asking = await context.ask(id);
    context.answer(id, context.openRequest(id), asSecret(given));
    const result: CallResult = await asking.result;
    expect(Object.keys(result)).toEqual(["text"]);
    expect(context.logs.some((line) => line.includes("ask_for_secret, ok in"))).toBe(true);
    noValue(wholeLog(context));
  });
});
