import type { ServerResponse } from "node:http";

type Fields = Record<string, unknown>;

const model = { id: "example", providerID: "test" };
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
  #answers = new Set<string>();

  constructor(sessionID: string) {
    this.#sessionID = sessionID;
  }

  async #write(line: string): Promise<void> {
    const stream = this.stream;
    if (!stream || stream.destroyed) return;
    await new Promise<void>((resolve) => stream.write(`data: ${line}\n\n`, () => resolve()));
  }

  #send(type: string, data: Fields = {}) {
    const seq = ++this.#seq;
    return this.#write(
      JSON.stringify({
        id: `evt_${seq}`,
        created: seq,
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
      model,
      started: 1,
    });
  }

  async #text(text: string, type = "text") {
    const part = { assistantMessageID: this.#message, ordinal: 0 };
    await this.#send(`session.${type}.started`, part);
    if (this.script !== "nodelta") {
      for (let start = 0; start < text.length; start += 64 * 1024) {
        await this.#send(`session.${type}.delta`, {
          ...part,
          delta: text.slice(start, start + 64 * 1024),
        });
      }
    }
    await this.#send(`session.${type}.ended`, { ...part, text });
  }

  async #tool(name: string, input: Fields, result: string) {
    const part = { assistantMessageID: this.#message, id: "call-1" };
    await this.#send("session.tool.input.started", { ...part, name });
    await this.#send("session.tool.called", { ...part, input, executed: true });
    if (this.script === "crash") process.exit(1);
    if (this.script === "errors") {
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
      await this.#text("Last");
      await this.#send("session.execution.succeeded");
    }
    return { data: this.#messages.slice(2), cursor: {} };
  }

  async answer(which: string) {
    this.#answers.add(which);
    if (this.#answers.size === 2) await this.#send("session.execution.succeeded");
  }

  async interrupt() {
    if (this.script !== "deaf")
      await this.#send("session.execution.interrupted", { reason: "user" });
  }

  async play(
    item: { id: string; payload: { text: string } },
    environment: Fields,
    resumed: boolean,
  ) {
    const [script, arg] = item.payload.text.split(" ");
    this.script = script;
    this.#answers.clear();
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
    switch (script) {
      case "slow":
      case "deaf":
      case "crash":
        await this.#send("session.text.delta", {
          assistantMessageID: this.#message,
          ordinal: 0,
          delta: "Working",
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
      case "requests":
        await this.#send("permission.asked", {
          id: "per_test",
          action: "shell",
          resources: ["echo test"],
        });
        await this.#send("form.created", {
          form: { sessionID: this.#sessionID, id: "frm_test", title: "Continue?", fields: [] },
        });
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
      case "flood":
        await this.#text("x".repeat(9 * 1024 * 1024));
        await this.#tool("shell", command, "y".repeat(9 * 1024 * 1024) + "end");
        break;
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
