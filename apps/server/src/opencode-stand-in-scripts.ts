import { createHash } from "node:crypto";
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

/** As OpenCode 2.7.0: each command on its own, without those that need no permission. */
export function askedResources(line: string) {
  return line
    .replace(/(^|\s)#.*$/gm, "")
    .split(/;|&&|\|\||[|&\n]/)
    .map((part) =>
      part
        .trim()
        .replace(/^[!(\s]+/, "")
        .replace(/[)\s]+$/, ""),
    )
    .filter((part) => part && !/^(?:cd\b|export\b|\w+=\S*$)/.test(part));
}

const model = { id: "example", providerID: "test" };
const usage = {
  tokens: { input: 10, output: 3, reasoning: 2, cache: { read: 4, write: 1 } },
  cost: 0.0000025,
};
const command = { command: "cat notes.txt" };
const output = "one\ntwo\n";
const time = { created: 1, completed: 2 };

const shellInput = (text: string): Fields & { command: string } =>
  text.startsWith("{") ? JSON.parse(text) : { command: text };

export class OpenCodeScripts {
  stream?: ServerResponse;
  tools?: import("./fake-tool-scripts.ts").FakeTools;
  #call?: AbortController;
  #messages: Fields[] = [];
  #continuing = false;
  script = "";
  #sessionID: string;
  #seq = 0;
  #message = "";
  #model: unknown = model;
  #received = 0;
  #permissions = new Map<string, Fields & { resources: string[] }>();
  #input: Fields = {};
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
    for (let start = 0; start < text.length; start += 64 * 1024) {
      await this.#send(`session.${type}.delta`, {
        ...part,
        delta: text.slice(start, start + 64 * 1024),
      });
      wrotePayload?.(64 * 1024);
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

  async #disconnect(prompt: string) {
    const assistant = (id: string, content: Fields) => ({
      type: "assistant",
      id,
      agent: "build",
      model,
      content: [content],
      time,
    });
    const before = this.#message;
    await this.#text("First");
    const middle = `msg_${this.#seq}_middle`;
    const last = `msg_${this.#seq}_last`;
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
      assistant(last, { type: "text", text: "Last" }),
      { type: "idle", id: "msg_idle", outcome: "succeeded", time },
    ];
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
      await this.#send("session.step.ended", { assistantMessageID: this.#message, ...usage }, 5);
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

  async #askShell(id: string, input: Fields & { command: string }) {
    const resources = askedResources(input.command);
    const decision = effect(this.#rules(), "shell", ...resources);
    if (decision === "deny") return this.#text("Denied");
    if (decision === "allow") return this.#text("Allowed");
    this.#input = input;
    const part = { assistantMessageID: this.#message, id };
    await this.#send("session.tool.input.started", { ...part, name: "shell" });
    await this.#send("session.tool.called", { ...part, input, executed: false });
    await this.#permission({
      id,
      action: "shell",
      resources,
      save: resources.map((resource) => resource.split(" ")[0] + " *"),
      source: { type: "tool", messageID: this.#message, id },
    });
  }

  async #ask(id: string, resource: string, action: string) {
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

  async #question() {
    const id = "frm_test";
    const form = {
      sessionID: this.#sessionID,
      id,
      title: "Continue?",
      fields: [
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
          minItems: 2,
          maxItems: 2,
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
      const action = this.#permissions.get(id)?.action;
      const resource = this.#permissions.get(id)?.resources[0];
      if (!resource) return;
      this.#permissions.delete(id);
      await this.#send("permission.replied", { requestID: id, reply });
      if (this.script === "mcp-ask" && typeof action === "string")
        await this.#tool(
          action,
          {},
          reply === "reject" ? "Declined" : "Allowed",
          id,
          reply === "reject",
        );
      else if (this.script === "mode")
        await this.#text(String(effect(this.#rules(), "shell", command.command)));
      else if (this.script !== "requests")
        await this.#tool(
          this.script === "ask-edit" ? "edit" : "shell",
          this.script === "ask-edit" ? { path: resource } : this.#input,
          reply === "reject" ? "Declined" : output,
          id,
          reply === "reject",
        );
    }
    if (!this.#permissions.size && !this.#forms.size)
      await this.#send("session.execution.succeeded");
  }

  async interrupt() {
    this.#call?.abort();
    this.#permissions.clear();
    if (this.script !== "deaf")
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
    if (this.script === "compact-quota") {
      const error = {
        type: "provider.quota",
        message: "Usage limit reached.",
        retryAfterMs: 600_000,
      };
      return this.#send("session.execution.failed", { error });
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

  rename(title: string) {
    return this.#send("session.renamed", { title });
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
    if (script === "history") {
      await this.#step();
      await this.#text("Old turn");
      await this.#send("session.execution.failed", {
        error: { type: "old", message: "Earlier failure" },
      });
    }
    await this.#send("session.inbox.enqueued", { inboxID: item.id, item });
    if (environment.command) await this.#send("session.inbox.delivered", { inboxID: item.id });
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
      case "mcp-ask":
        await this.#ask("per_show", "*", "whaleshark_show_message");
        await this.#step();
        await this.#ask("per_create", "*", "whaleshark_terminal_create");
        if (this.#permissions.size) {
          if (arg === "reconnect") this.stream?.end();
          return;
        }
        break;
      case "mcp-echo": {
        const token = this.tools!.token;
        process.stderr.write(`echo ${token}\n`);
        const escaped = Array.from(
          token,
          (c) => "\\u" + c.charCodeAt(0).toString(16).padStart(4, "0"),
        ).join("");
        await this.#write(`{"${escaped}":"${escaped}"}`);
        await this.#write(`{${token}`);
        await this.#text("x".repeat(65516) + token);
        await this.#tool("whaleshark_show_message", { [token]: token }, token);
        break;
      }
      case "mcp-message":
      case "mcp-find-secret":
      case "mcp-hold": {
        const tools = this.tools;
        if (!tools) throw new Error("Missing registration");
        const {
          toolsMessageText,
          holdReason,
          secretTool,
          secretFindQuery,
          secretLabel,
          secretReason,
          secretHashPrefix,
        } = await import("./fake-tool-scripts.ts");
        const { signal } = (this.#call = new AbortController());
        const names = await tools.names();
        if (!names.includes("show_message")) throw new Error("Missing core tools");
        if (script === "mcp-find-secret" && !names.includes(secretTool)) {
          const changed = tools.listChanged();
          await tools.call("find_tools", { query: secretFindQuery });
          await changed;
          if (!(await tools.names()).includes(secretTool))
            throw new Error("Missing discovered tool");
        }
        const result =
          script === "mcp-message"
            ? await tools.call("show_message", { text: toolsMessageText })
            : script === "mcp-hold"
              ? await tools.call("keep_working", { reason: holdReason, minutes: 1 })
              : await tools.call(
                  secretTool,
                  { label: secretLabel, reason: secretReason },
                  { redacted: true, signal },
                );
        if (signal.aborted) return;
        if (result.kind !== "result" || result.isError)
          return this.#send("session.execution.failed", {
            error: { type: "tool", message: "Tool call failed." },
          });
        if (script === "mcp-find-secret")
          await this.#text(
            secretHashPrefix + createHash("sha256").update(result.text).digest("hex"),
          );
        break;
      }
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
        await this.#send("session.step.ended", { ...step, cost: 1 }, 2);
        await this.#send("session.step.ended", step, 3);
        const assistant = { type: "assistant", time, content: [], model, ...usage };
        if (arg === "replay") {
          this.#continuing = true;
          this.#messages = [
            {
              ...assistant,
              id: this.#message,
              tokens: { ...usage.tokens, input: 21 },
              durable: { seq: 6 },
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
      case "ask-shell":
      case "mode":
      case "ask-edit": {
        if (script === "ask-edit") await this.#ask("per_test", arg ?? "notes.txt", "edit");
        else if (script === "ask-shell")
          await this.#askShell(
            "per_test",
            shellInput(item.payload.text.slice("ask-shell ".length)),
          );
        else await this.#askShell("per_test", command);
        if (this.#permissions.size) return;
        break;
      }
      case "requests":
        await this.#permission({
          id: "per_test",
          action: "shell",
          resources: ["echo test"],
        });
        await this.#question();
        return;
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
      case "no-title":
        await this.#send("session.renamed");
        await this.rename("");
        await this.rename(" \t\n ");
        await this.#send("session.renamed", { sessionID: "ses_other", title: "Wrong session" });
        break;
      case "placeholder-titles":
        await this.rename("New session - 2026-12-19T18:30:59.706Z");
        await this.rename("Child session - 2026-12-19T18:31:00.000Z");
        await this.rename("New session - improve startup");
        break;
      case "native-title":
        await this.rename("\n Title: “Login\t button colour.”\nDiscarded line");
        await this.rename("Later title");
        break;
      case "drop-stream":
        await this.#disconnect(item.id);
        return;
      case "env":
        await this.#text(JSON.stringify(environment));
        break;
      case "history":
        await this.#text(resumed ? `Resumed ${this.#sessionID}` : "New session");
        break;
      case "default":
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
    if (script === "exit") process.exit(0);
  }
}
