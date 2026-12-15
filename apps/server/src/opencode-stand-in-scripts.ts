import { floodWriter } from "./test-load.ts";
import type { ServerResponse } from "node:http";
import type { Rule } from "./opencode-permissions.ts";

export function effect(rules: Rule[], action: string, ...resources: string[]) {
  const matches = (pattern: string, value: string) =>
    new RegExp(
      "^" +
        pattern
          .split("*")
          .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
          .join(".*") +
        "$",
    ).test(value.replaceAll("\\", "/"));
  const decisions = resources.map(
    (resource) =>
      rules.findLast((r) => matches(r.action, action) && matches(r.resource, resource))?.effect,
  );
  if (decisions.includes("deny")) return "deny";
  return decisions.every((decision) => decision === "allow") ? "allow" : "ask";
}

type Fields = Record<string, unknown>;

const model = { id: "example", providerID: "test" };
const usage = {
  tokens: { input: 10, output: 3, reasoning: 2, cache: { read: 4, write: 1 } },
  cost: 0.0000025,
};
const command = { command: "cat notes.txt" };
const output = "one\ntwo\n";
const time = { created: 1, completed: 2 };

export class OpenCodeScripts {
  stream?: ServerResponse;
  #messages: Fields[] = [];
  #continuing = false;
  script = "";
  #sessionID: string;
  #seq = 0;
  #message = "";
  #model: unknown = model;
  #received = 0;
  #permissions = new Map<string, Fields & { resources: string[] }>();
  #forms = new Map<string, Fields>();
  #rules: () => Rule[];

  constructor(sessionID: string, rules: () => Rule[]) {
    this.#rules = rules;
    this.#sessionID = sessionID;
  }

  async #write(line: string): Promise<void> {
    const stream = this.stream;
    if (!stream || stream.destroyed) return;
    await new Promise<void>((resolve) => stream.write(`data: ${line}\n\n`, () => resolve()));
  }

  #send(type: string, data: Fields = {}, sequence?: number) {
    const seq = ++this.#seq;
    return this.#write(
      JSON.stringify({
        id: `evt_${seq}`,
        durable: sequence === undefined ? undefined : { seq: sequence },
        created: Date.now(),
        type,
        data: { sessionID: this.#sessionID, ...data },
      }),
    );
  }

  async #step() {
    this.#message = `msg_${this.#seq}`;
    await this.#send("session.step.started", {
      assistantMessageID: this.#message,
      agent: "build",
      model: this.#model,
      started: 1,
    });
  }

  async #text(text: string, type = "text", wrotePayload?: (bytes: number) => void) {
    const part = { assistantMessageID: this.#message, ordinal: 0 };
    await this.#send(`session.${type}.started`, part);
    if (this.script !== "nodelta") {
      for (let start = 0; start < text.length; start += 64 * 1024) {
        await this.#send(`session.${type}.delta`, {
          ...part,
          delta: text.slice(start, start + 64 * 1024),
        });
        wrotePayload?.(64 * 1024);
      }
    }
    await this.#send(`session.${type}.ended`, { ...part, text });
  }

  async #tool(name: string, input: Fields, result: string, id = "call-1", failed = false) {
    const part = { assistantMessageID: this.#message, id };
    await this.#send("session.tool.input.started", { ...part, name });
    await this.#send("session.tool.called", { ...part, input, executed: true });
    if (this.script === "crash") process.exit(1);
    if (failed || this.script === "errors") {
      await this.#send("session.tool.failed", {
        ...part,
        executed: true,
        error: { type: "tool", message: result },
      });
    } else {
      await this.#send("session.tool.success", {
        ...part,
        executed: true,
        content: [{ type: "text", text: result }],
        metadata: { exit: 0 },
      });
    }
  }

  async #disconnect(position: string, prompt: string) {
    const assistant = (id: string, content: Fields) => ({
      type: "assistant",
      id,
      agent: "build",
      model,
      content: [content],
      time,
    });
    const before = this.#message;
    if (position !== "before") await this.#text("First");
    const middle = `msg_${this.#seq}_middle`;
    const last = `msg_${this.#seq}_last`;
    if (position === "after") {
      this.#message = middle;
      await this.#tool("shell", command, output);
      this.#message = last;
      await this.#text("Last");
    }
    this.#messages = [
      assistant("msg_old", { type: "text", text: "Old turn" }),
      { type: "user", id: prompt, text: "drop-stream", time },
      assistant(before, { type: "text", text: "First" }),
      assistant(middle, {
        type: "tool",
        id: "call-1",
        name: "shell",
        time,
        state: {
          status: "completed",
          input: command,
          content: [{ type: "text", text: output }],
          metadata: { exit: 0 },
        },
      }),
    ];
    if (position === "live") {
      this.#message = last;
      this.#continuing = true;
      this.#messages.push({
        ...assistant(last, { type: "text", text: "La" }),
        time: { created: 1 },
      });
    } else {
      this.#messages.push(assistant(last, { type: "text", text: "Last" }), {
        type: "idle",
        id: "msg_idle",
        outcome: "succeeded",
        time,
      });
    }
    this.#messages.reverse();
    this.stream?.end();
  }

  async page(query: URLSearchParams) {
    if (query.get("order") === "desc") {
      const data = this.#messages.slice(0, 2);
      const cursor = this.#messages.length > 2 ? { next: "older&more" } : {};
      return { data, cursor };
    }
    if (query.get("cursor") !== "older&more" || query.has("order")) return;
    if (this.#continuing) {
      this.#continuing = false;
      if (this.script === "usage")
        await this.#send("session.step.ended", { assistantMessageID: this.#message, ...usage }, 5);
      else await this.#text("Last");
      await this.#send("session.execution.succeeded");
    }
    return { data: this.#messages.slice(2), cursor: {} };
  }

  pending(route: string) {
    return route === "/form" ? [...this.#forms.values()] : [...this.#permissions.values()];
  }

  #permission(request: Fields & { id: string; resources: string[] }) {
    this.#permissions.set(request.id, { sessionID: this.#sessionID, ...request });
    return this.#send("permission.asked", request);
  }

  async #ask(id: string, resource: string, action = "shell") {
    const decision = effect(this.#rules(), action, resource);
    if (decision === "deny") return this.#text("Denied");
    if (decision === "allow") return this.#text("Allowed");
    const metadata =
      action === "edit"
        ? { files: [{ file: resource, status: "modified", patch: "@@ -1 +1 @@\n-one\n+two\n" }] }
        : undefined;
    await this.#permission({
      id,
      action,
      resources: [resource],
      metadata,
      message: "Check this action.",
      source: { type: "tool", messageID: this.#message, id },
    });
  }

  async #question(other = false) {
    const id = "frm_test";
    const form = {
      sessionID: this.#sessionID,
      id,
      title: "Continue?",
      fields: other
        ? [{ type: "external", key: "link" }]
        : [
            {
              type: "string",
              key: "colour",
              title: "Colour",
              description: "Which colour?",
              options: [{ label: "Blue", value: "b", description: "The sea" }],
            },
            {
              type: "multiselect",
              key: "items",
              title: "Items",
              custom: true,
              options: [
                { label: "One", value: "1" },
                { label: "Two", value: "2" },
              ],
            },
            { type: "string", key: "note" },
          ],
    };
    this.#forms.set(id, form);
    await this.#send("form.created", { form });
  }

  async answer(id: string, reply: unknown) {
    if (this.#forms.delete(id)) {
      await this.#send(reply === null ? "form.cancelled" : "form.replied", { id });
      if (reply !== null) await this.#text(JSON.stringify(reply));
    } else {
      const resource = this.#permissions.get(id)?.resources[0];
      if (!resource) return;
      this.#permissions.delete(id);
      if (this.script === "ask-sixteen") return;
      await this.#send("permission.replied", { requestID: id, reply });
      if (this.script === "mode")
        await this.#text(String(effect(this.#rules(), "shell", command.command)));
      else if (this.script !== "requests" && this.script !== "drop-requests")
        await this.#tool(
          this.script === "ask-edit" ? "edit" : "shell",
          this.script === "ask-edit" ? { path: resource } : { command: resource },
          reply === "reject" ? "Declined" : output,
          id,
          reply === "reject",
        );
    }
    if (!this.#permissions.size && !this.#forms.size)
      await this.#send("session.execution.succeeded");
  }

  async interrupt() {
    if (this.script !== "deaf" && this.script !== "late-mode")
      await this.#send("session.execution.interrupted", { reason: "user" });
  }

  async steer(id: string, text: string, files: unknown) {
    await this.#send("session.inbox.enqueued", { inboxID: id });
    if (text === "reconnect") {
      this.#messages.unshift({ type: "idle", outcome: "succeeded" }, { type: "user", id, text });
      this.stream?.end();
      return;
    }
    await this.#send("session.inbox.delivered", { inboxID: id });
    await this.#send("session.inbox.delivered", { inboxID: id });
    if (this.script !== "steer") return;
    if (files) {
      await this.#step();
      await this.#text(JSON.stringify(files));
    }
    if (++this.#received === 2 || text === "finish")
      await this.#send("session.execution.succeeded");
  }

  async compact(id: string) {
    const reason = "manual";
    await this.#send("session.inbox.enqueued", { inboxID: id });
    await this.#send("session.execution.started");
    await this.#send("session.compaction.started", { reason, inputID: id });
    if (this.script === "compact-hold") return;
    if (this.script === "compact-quota" || this.script === "compact-quota-replay") {
      const error = {
        type: "provider.quota",
        message: "Usage limit reached.",
        retryAfterMs: 600_000,
      };
      if (this.script === "compact-quota") return this.#send("session.execution.failed", { error });
      this.#messages = [
        { type: "idle", outcome: "failed", error, time: { created: Date.now() } },
        { type: "compaction", id, status: "failed", reason, error },
      ];
      return this.stream?.end();
    }
    if (this.script === "compact-replay") {
      this.#messages = [
        { type: "idle", outcome: "succeeded" },
        { type: "compaction", id, status: "completed", reason },
      ];
      this.stream?.end();
      return;
    }
    if (this.script === "compact-fail")
      await this.#send("session.compaction.failed", {
        reason,
        inputID: id,
        error: { type: "model", message: "Could not compact." },
      });
    else await this.#send("session.compaction.ended", { reason, text: "Summary" });
    await this.#send("session.execution.succeeded");
  }

  async play(
    item: { id: string; payload: { text: string } },
    environment: Fields,
    resumed: boolean,
  ) {
    const [script, arg] = item.payload.text.split(" ");
    this.script = script;
    this.#model = environment.model ?? model;
    this.#received = 0;
    this.#messages = [{ type: "user", id: item.id, text: item.payload.text, time }];
    this.#permissions.clear();
    this.#forms.clear();
    if (script === "drop-requests") {
      this.#messages = [{ type: "user", id: item.id, text: script, time }];
      const stream = this.stream;
      this.stream = undefined;
      await this.#ask("per_test", command.command);
      await this.#question();
      stream?.end();
      return;
    }
    if (script === "history" || script === "early") {
      await this.#step();
      await this.#text("Old turn");
      await this.#send("session.execution.failed", {
        error: { type: "old", message: "Earlier failure" },
      });
    }
    await this.#send("session.inbox.enqueued", { inboxID: item.id, item });
    if (script === "idle-only") return this.#send("session.idle");
    await this.#send("session.execution.started");
    await this.#step();
    if (environment.command) {
      await this.#text(
        JSON.stringify({
          name: environment.command,
          text: item.payload.text,
          files: environment.files,
        }),
      );
      return this.#send("session.execution.succeeded");
    }
    switch (script) {
      case "steer":
      case "steer-keep":
        await this.#text("Working");
        return;
      case "models":
        await this.#text(JSON.stringify(this.#model));
        break;
      case "look":
        await this.#text(JSON.stringify({ text: item.payload.text, files: environment.files }));
        break;
      case "commands":
        await this.#send("command.updated");
        break;
      case "compact":
        await this.#send("session.compaction.started", { reason: "auto" });
        await this.#send("session.compaction.ended", { reason: "auto", text: "Summary" });
        break;
      case "limit-stop": {
        const error = {
          type: arg === "ordinary" ? "provider.rate-limit" : "provider.go-limit",
          message: "Usage limit reached. " + process.env.OPENCODE_PASSWORD,
          response: { body: "private quota response" },
          retryAfterMs: arg?.endsWith("reset") ? 600_000 : undefined,
        };
        if (arg?.startsWith("recover")) {
          this.#messages.unshift({
            type: "idle",
            time: { created: Date.now() },
            outcome: "failed",
            error,
          });
          this.stream?.end();
          return;
        }
        return this.#send("session.execution.failed", { error });
      }
      case "usage": {
        await this.#send("session.usage.updated", { tokens: { input: 9999 } });
        await this.#send("session.usage.recorded", { source: "title", ...usage });
        const step = { assistantMessageID: this.#message, ...usage };
        await this.#send("session.step.ended", {
          ...step,
          sessionID: "ses_child",
          assistantMessageID: "msg_child",
          cost: 10,
        });
        if (arg === "crash") {
          await this.#send("session.step.ended", step);
          await this.#text("Working");
          return process.exit(1);
        }
        if (arg === "stop") {
          await this.#send("session.step.ended", { ...step, cost: 0 });
          return this.#text("Working");
        }
        if (arg === "fail" || arg === "cost") {
          const error = { type: "provider", message: "No provider available." };
          await this.#send("session.step.failed", {
            assistantMessageID: this.#message,
            error,
            ...(arg === "cost" ? { cost: 0.25 } : { tokens: usage.tokens }),
          });
          return this.#send("session.execution.failed", { error });
        }
        await this.#send("session.step.ended", { ...step, cost: 1 }, 2);
        await this.#send("session.step.ended", step, 3);
        const assistant = { type: "assistant", time, content: [], model, ...usage };
        if (arg === "replay" || arg === "idle") {
          this.#continuing = true;
          this.#messages = [
            ...(arg === "idle"
              ? [
                  {
                    type: "idle",
                    outcome: "failed",
                    error: { type: "provider", message: "No provider available." },
                  },
                ]
              : []),
            {
              ...assistant,
              id: this.#message,
              tokens: { ...usage.tokens, input: 21 },
              durable: { seq: arg === "idle" ? 4 : 6 },
            },
            { ...assistant, id: "msg_child", sessionID: "ses_child" },
            { ...assistant, id: "msg_recovered" },
            ...this.#messages,
            { ...assistant, id: "msg_old" },
          ];
          return this.stream?.end();
        }
        await this.#step();
        await this.#send("session.step.ended", { ...step, assistantMessageID: this.#message });
        this.#model = { providerID: "test", id: "plain" };
        await this.#step();
        await this.#send("session.step.ended", {
          ...step,
          assistantMessageID: this.#message,
          cost: 0,
        });
        await this.#send("session.execution.succeeded");
        await this.#send("session.step.ended", { ...step, cost: 12 });
        return;
      }
      case "late-mode":
      case "slow":
      case "deaf":
      case "crash":
        await this.#send("session.text.delta", {
          assistantMessageID: this.#message,
          ordinal: 0,
          delta: "Working…",
        });
        if (script === "crash") await this.#tool("shell", command, "");
        return;
      case "fail":
        await this.#send("session.execution.failed", {
          error: { type: "provider", message: "No provider available." },
        });
        return;
      case "subagent":
        await this.#send("session.text.ended", {
          sessionID: "ses_child",
          assistantMessageID: "msg_child",
          ordinal: 0,
          text: "Child output",
        });
        await this.#send("session.execution.failed", {
          sessionID: "ses_child",
          error: { type: "child", message: "Child failed" },
        });
        await this.#tool("task", { prompt: "Explore" }, "Result");
        break;
      case "echoes": {
        const password = process.env.OPENCODE_PASSWORD as string;
        const escaped = Array.from(
          password,
          (char) => "\\u" + char.charCodeAt(0).toString(16).padStart(4, "0"),
        ).join("");
        const part = { assistantMessageID: this.#message, ordinal: 0 };
        await this.#send("session.text.delta", { ...part, delta: password.slice(0, 20) });
        await this.#send("session.text.delta", { ...part, delta: password.slice(20) });
        const tool = { assistantMessageID: this.#message, id: "call-1" };
        await this.#send("session.tool.input.started", { ...tool, name: "unknown" });
        await this.#write(
          JSON.stringify({
            type: "session.tool.called",
            data: {
              sessionID: this.#sessionID,
              ...tool,
              executed: true,
              input: { placeholder: true },
            },
          }).replace("placeholder", escaped),
        );
        process.stderr.write("key " + escaped + "\n");
        break;
      }
      case "errors":
        await this.#tool("shell", command, "No such file");
        break;
      case "trust":
        await this.#text(
          JSON.stringify({
            folder: process.cwd(),
            trusted: environment.trusted,
            skip:
              process.env.OPENCODE_CONFIG_PROJECT_DISABLE ??
              process.env.OPENCODE_DISABLE_PROJECT_CONFIG ??
              null,
          }),
        );
        break;
      case "ask":
      case "ask-fail":
      case "mode":
      case "ask-edit":
      case "ask-other-client":
      case "ask-twice": {
        if (script === "ask-edit") await this.#ask("per_test", arg ?? "notes.txt", "edit");
        else await this.#ask("per_test", command.command);
        if (script === "ask-twice") await this.#ask("per_second", "pwd");
        if (script === "ask-other-client") {
          await this.#send("permission.replied", { requestID: "per_test", reply: "reject" });
          this.#permissions.clear();
        }
        if (this.#permissions.size) return;
        break;
      }
      case "ask-sixteen":
        for (let i = 0; i < 16; i++) await this.#ask("per_" + i, "echo " + i);
        return;
      case "requests":
        await this.#permission({
          id: "per_test",
          action: "shell",
          resources: ["echo test"],
        });
        await this.#question();
        return;
      case "question":
      case "question-other":
        await this.#question(script === "question-other");
        return;
      case "malformed":
        await this.#write("{");
        await this.#send("session.unknown");
        await this.#send("session.text.delta", {
          assistantMessageID: this.#message,
          ordinal: 0,
          delta: 5,
        });
        await this.#send("session.execution.interrupted", { reason: 42 });
        await this.#send("session.execution.failed", { error: "bad" });
        await this.#write("x".repeat(17 * 1024 * 1024 - "data: ".length));
        await this.#text("Still here");
        break;
      case "flood": {
        const wrotePayload = await floodWriter(27 * 1024 * 1024);
        for (let index = 0; index < 3; index++) {
          if (index) await this.#step();
          await this.#text("x".repeat(9 * 1024 * 1024), "text", wrotePayload);
        }
        await this.#tool("shell", command, "y".repeat(9 * 1024 * 1024) + "end");
        break;
      }
      case "loop":
        this.#messages = [{ type: "user", id: item.id, text: "loop", time }];
        this.stream?.end();
        return;
      case "drop-stream":
        await this.#disconnect(arg, item.id);
        return;
      case "env":
        await this.#text(JSON.stringify(environment));
        break;
      case "history":
        await this.#text(resumed ? `Resumed ${this.#sessionID}` : "New session");
        break;
      case "default":
      case "nodelta":
        await this.#text("Thinking", "reasoning");
        await this.#text("Reading");
        await this.#tool("shell", command, output);
        await this.#step();
        await this.#text("Finished");
        break;
      default:
        await this.#text("Hello");
    }
    await this.#send(script === "idle" ? "session.idle" : "session.execution.succeeded");
    if (script === "late") {
      await this.#send("session.execution.failed", {
        error: { type: "late", message: "Too late" },
      });
      await this.#step();
      await this.#text("Too late");
    }
    if (script === "exit") process.exit(0);
  }
}
