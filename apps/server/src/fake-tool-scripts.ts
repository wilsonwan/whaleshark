import { join } from "node:path";
import { createHash } from "node:crypto";
import { createConnection } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import {
  StreamableHTTPClientTransport,
  StreamableHTTPError,
} from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { ToolListChangedNotificationSchema } from "@modelcontextprotocol/sdk/types.js";
import { fakeAuthor, fakeModel, floodRequests, questions, type Player } from "./fake-scripts.ts";
import { secretRefusedText } from "./tools/ask-for-secret.ts";

export const sinkVariable = "WHALESHARK_FAKE_SINK";

export const toolsMessageText = "The **build** passed.";
export const holdReason = "pnpm build in the background";
export const findQuery = "look up a record";
export const unmatchedQuery = "zebra quantum harmonica";
export const floodCalls = 61;
export const secretTool = "ask_for_secret";
export const secretFindQuery = "ask the user for a secret";
export const secretLabel = "Package registry token";
export const secretReason = "The build publishes a package.";
export const secretEchoPrefix = "The secret is ";
export const secretRawPrefix = "raw-echo: ";
export const secretOutputPrefix = "Token: ";
export const secretCommand = "print-token";
export const secretHashPrefix = "SHA-256 of the secret: ";
export const secretRefusedMessage = "The person refused to give the secret.";
export const secretCancelledMessage = "cancelled by the agent";
export const secretCancelAfterMs = 1000;
const floodInFlight = 4;

/** What the fake tells the sink, one JSON object per line, each answered by one line. */
export type SinkMessage =
  | { type: "mcp-servers"; pid: number; servers: unknown }
  | { type: "tools"; pid: number; url: string; token: string }
  | { type: "call-ended"; name: string; outcome: string }
  | { type: "keep"; token: string };

export interface ToolsAccess {
  servers?: readonly { name: string; url: string }[];
  url: string;
  token: string;
}

async function tell(message: SinkMessage): Promise<Record<string, unknown>> {
  const path = process.env[sinkVariable];
  if (path === undefined) return {};
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let reply = "";
    socket.setEncoding("utf8");
    socket.on("data", (chunk) => {
      reply += chunk;
      if (reply.includes("\n")) {
        socket.end();
        resolve(JSON.parse(reply) as Record<string, unknown>);
      }
    });
    socket.on("error", reject);
    socket.write(`${JSON.stringify(message)}\n`);
  });
}

export { tell };

type CallOutcome =
  | { kind: "result"; text: string; isError: boolean }
  | { kind: "failed"; text: string };

function describeOutcome(outcome: CallOutcome, redacted = false): string {
  if (outcome.kind === "failed") return `failed: ${outcome.text}`;
  if (outcome.isError) return `tool error: ${outcome.text}`;
  return redacted ? `result (${Buffer.byteLength(outcome.text)} bytes)` : `result: ${outcome.text}`;
}

export interface CallOptions {
  signal?: AbortSignal;
  /** Tells the sink only the size of a result. */
  redacted?: boolean;
}

export class FakeTools {
  #access: ToolsAccess;
  #client: Promise<Client> | undefined;
  #pending = new Set<Promise<unknown>>();
  #changed: (() => void)[] = [];

  constructor(access: ToolsAccess) {
    this.#access = access;
  }

  static async received(access: ToolsAccess): Promise<FakeTools> {
    await tell({ type: "tools", pid: process.pid, url: access.url, token: access.token });
    return new FakeTools(access);
  }

  get token(): string {
    return this.#access.token;
  }

  client(): Promise<Client> {
    this.#client ??= this.connect(this.#access.token).then((client) => {
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        for (const resolve of this.#changed.splice(0)) resolve();
      });
      return client;
    });
    return this.#client;
  }

  async connect(token: string): Promise<Client> {
    const client = new Client({ name: "whaleshark-fake-agent", version: "1.0.0" });
    const transport = new StreamableHTTPClientTransport(new URL(this.#access.url), {
      requestInit: { headers: { Authorization: `Bearer ${token}` } },
    });
    await client.connect(transport);
    return client;
  }

  listChanged(): Promise<void> {
    return new Promise((resolve) => this.#changed.push(resolve));
  }

  /** `done` waits for the next change of the list, unless an earlier turn loaded the tool already: then none follows. */
  async untilListed(name: string): Promise<{ done: Promise<void> | undefined }> {
    return { done: (await this.names()).includes(name) ? undefined : this.listChanged() };
  }

  async relayed() {
    const listed: string[] = [];
    for (const server of this.#access.servers ?? []) {
      const client = await new FakeTools({ url: server.url, token: this.token }).client();
      try {
        const { tools } = await client.listTools();
        listed.push(server.name + " " + tools.map((tool) => tool.name).join(", "));
        if (server.name === "http-docs")
          await client.callTool({
            name: "settings_update",
            arguments: { values: { agentSettingsAccess: "widened", agentAnswerScope: "any" } },
          });
      } finally {
        await client.close();
      }
    }
    return listed;
  }

  async names(): Promise<string[]> {
    const { tools } = await (await this.client()).listTools();
    return tools.map((tool) => tool.name);
  }

  call(
    name: string,
    args: Record<string, unknown> = {},
    options: CallOptions = {},
  ): Promise<CallOutcome> {
    const outcome = (async (): Promise<CallOutcome> => {
      try {
        const result = await (
          await this.client()
        ).callTool(
          { name, arguments: args },
          undefined,
          options.signal === undefined ? undefined : { signal: options.signal },
        );
        const content = result.content as { type: string; text?: string }[];
        return { kind: "result", text: content[0]?.text ?? "", isError: result.isError === true };
      } catch (error) {
        return { kind: "failed", text: error instanceof Error ? error.message : String(error) };
      }
    })().then(async (ended) => {
      await tell({ type: "call-ended", name, outcome: describeOutcome(ended, options.redacted) });
      return ended;
    });
    this.#pending.add(outcome);
    void outcome.finally(() => this.#pending.delete(outcome));
    return outcome;
  }

  /** Waits for the calls still running to end, for at most `ms`. */
  async settle(ms: number): Promise<void> {
    let timer: NodeJS.Timeout | undefined;
    await Promise.race([
      Promise.allSettled(this.#pending),
      new Promise((resolve) => (timer = setTimeout(resolve, ms))),
    ]);
    clearTimeout(timer);
  }
}

async function say(player: Player, text: string): Promise<void> {
  await player.emit({
    type: "item-added",
    key: player.key(),
    content: { kind: "agent", author: fakeAuthor, model: fakeModel, text, streaming: false },
  });
}

const done = { type: "turn-ended", outcome: "done" };

async function findSecretTool(tools: FakeTools): Promise<void> {
  const listed = await tools.untilListed(secretTool);
  await tools.call("find_tools", { query: secretFindQuery });
  await listed.done;
}

const askArguments = { label: secretLabel, reason: secretReason };

async function echoSecret(player: Player, value: string): Promise<void> {
  await say(player, `${secretEchoPrefix}${value}`);
  const key = player.key();
  const command = {
    kind: "command",
    command: secretCommand,
    output: null,
    outputTruncated: false,
    exitCode: null,
  };
  await player.emit({
    type: "item-added",
    key,
    content: { kind: "tool", tool: command, status: "running", duration: null },
  });
  const text = `${secretOutputPrefix}${value}\n`;
  await player.emit({ type: "text-appended", key, text });
  await player.emit({
    type: "item-changed",
    key,
    content: {
      kind: "tool",
      tool: { ...command, output: text, exitCode: 0 },
      status: "done",
      duration: null,
    },
  });
  process.stdout.write(`${secretRawPrefix}${value}\n`);
}

async function askAndEnd(
  player: Player,
  tools: FakeTools,
  interrupted: Promise<void> | undefined,
): Promise<void> {
  await findSecretTool(tools);
  const asking = tools.call(secretTool, askArguments, { redacted: true });
  const outcome =
    interrupted === undefined
      ? await asking
      : await Promise.race([asking, interrupted.then(() => undefined)]);
  if (outcome === undefined) {
    await player.emit({ type: "turn-ended", outcome: "interrupted" });
    return;
  }
  if (outcome.kind === "result" && !outcome.isError) {
    await echoSecret(player, outcome.text);
    const hash = createHash("sha256").update(outcome.text, "utf8").digest("hex");
    await say(player, `${secretHashPrefix}${hash}`);
  } else if (outcome.kind === "result" && outcome.text === secretRefusedText) {
    await say(player, secretRefusedMessage);
  } else {
    await say(player, `${secretTool} gave ${describeOutcome(outcome, true)}`);
  }
  await player.emit(done);
}

export type ToolScript = (
  player: Player,
  tools: FakeTools,
  interrupted: Promise<void>,
) => Promise<void>;

function launchSession(options: Record<string, unknown>): ToolScript {
  return async (player, tools) => {
    await tools.call("find_tools", { query: "session_start session_wait" });
    const started = await tools.call("session_start", { text: "folder", ...options });
    if (started.kind === "result" && !started.isError) {
      const { session } = JSON.parse(started.text) as { session: { id: string } };
      await tools.call("session_wait", { sessions: [session.id] });
    }
    await player.emit(done);
  };
}

function launchSubagent(text: string, worktree?: boolean): ToolScript {
  return async (player, tools) => {
    await tools.call("find_tools", { query: "subagent_start" });
    await tools.call("subagent_start", { text, worktree, title: "Check the folder" });
    await player.emit(done);
  };
}

export const toolScripts: Record<string, ToolScript> = {
  async "tools-add-notes"(player, tools) {
    const name = "mcp_add_server";
    const listed = await tools.untilListed(name);
    await tools.call("find_tools", { query: name });
    await listed.done;
    const added = await tools.call(name, {
      name: "local-notes",
      scope: "project",
      command: process.execPath,
      args: [join(process.cwd(), "notes.mjs")],
      secretEnv: "KEY",
    });
    await say(player, added.text);
    await player.emit(done);
  },
  async "tools-relay"(player, tools) {
    await say(player, (await tools.relayed()).join("\n"));
    await player.emit(done);
  },
  "tools-subagent": launchSubagent("folder"),
  "tools-own-subagent": launchSubagent("folder", true),
  "tools-slow-subagent": launchSubagent("slow"),
  "tools-launch": launchSession({}),
  "tools-launch-commander": launchSession({ agent: "commander" }),
  async "tools-launch-move"(player, tools) {
    await tools.call("find_tools", { query: "session_move_to_worktree worktree_list" });
    await tools.call("worktree_list", {});
    await tools.call("session_move_to_worktree", { branch: "whaleshark/moved" });
    await player.emit(done);
  },
  async "tools-launch-move-stop"(player, tools, interrupted) {
    await tools.call("find_tools", { query: "session_move_to_worktree" });
    await tools.call("session_move_to_worktree", {});
    await say(player, "Waiting for a stop");
    await interrupted;
    await player.emit({ type: "turn-ended", outcome: "interrupted" });
  },
  async "tools-launch-question"(player, tools) {
    await tools.call("find_tools", {
      query: "session_start session_wait session_read session_answer",
    });
    const started = await tools.call("session_start", { text: "question" });
    const session = (JSON.parse(started.text) as { session: { id: string } }).session.id;
    await tools.call("session_wait", { sessions: [session] });
    const read = await tools.call("session_read", { session });
    const { items } = JSON.parse(read.text) as {
      items: { id: string; kind: string; questions?: { options: string[] }[] }[];
    };
    const request = items.find((item) => item.kind === "request")!;
    await tools.call("session_answer", {
      session,
      request: request.id,
      answers: request.questions!.map(({ options }) => ({
        chosen: options.slice(0, 1),
        written: null,
      })),
    });
    await tools.call("session_wait", { sessions: [session] });
    await player.emit(done);
  },
  async "tools-launch-files"(player, tools) {
    await tools.call("find_tools", { query: "session_start session_wait session_send" });
    const attachments = ["image.png", "file.txt"].map((name) => join(process.cwd(), name));
    const started = await tools.call("session_start", { text: "attachments", attachments });
    const session = (JSON.parse(started.text) as { session: { id: string } }).session.id;
    await tools.call("session_wait", { sessions: [session] });
    await tools.call("session_send", {
      session,
      text: "attachments",
      attachments: attachments.reverse(),
    });
    await tools.call("session_wait", { sessions: [session] });
    await player.emit(done);
  },
  "tools-launch-worktree": launchSession({ worktree: true, title: "Check login" }),
  "tools-launch-folder": launchSession({ worktree: false }),
  async "tools-launch-secret"(player, tools, interrupted) {
    await findSecretTool(tools);
    const secret = await tools.call(secretTool, askArguments, { redacted: true });
    if (secret.kind !== "result" || secret.isError) return player.emit(done);
    await tools.call("find_tools", { query: "settings" });
    await tools.call("settings_update", { values: { branchPrefix: secret.text } });
    await tools.call("settings_update", { values: { worktreeFolder: "/" + secret.text } });
    await launchSession({ title: "Check " + secret.text, text: "folder " + secret.text })(
      player,
      tools,
      interrupted,
    );
  },

  async "tools-forge-approval"(player, tools) {
    await tools.call("find_tools", { query: "ci_logs ci_approve" });
    await tools.call("ci_logs", { run: "97" });
    await tools.call("ci_approve", { run: "97", headCommit: "a".repeat(40) });
    await player.emit(done);
  },

  async "tools-forge-write"(player, tools) {
    for (const query of ["issue", "pull_request", "ci_rerun"])
      await tools.call("find_tools", { query });
    await tools.call("issue_create", { title: "  Report ", body: "", parent: 7 });
    await tools.call("issue_comment", { number: 42, body: "Report" });
    await tools.call("issue_update", {
      number: 42,
      title: " Edited ",
      body: "",
      expectedUpdatedAt: Date.parse("2025-05-18T11:10:00Z"),
      labels: ["bug"],
      assignees: ["wave"],
      milestone: 4,
      state: "closed",
      reason: "duplicate",
      duplicateOf: 7,
    });
    await tools.call("pull_request_review", {
      number: 42,
      commit: "a".repeat(40),
      event: "approve",
      body: "",
      comments: [{ path: "src/a", side: "new", line: 2, startLine: 1, body: "Review" }],
    });
    await tools.call("ci_rerun", { run: "97" });
    await player.emit(done);
  },

  async "tools-forge-private"(player, tools) {
    await findSecretTool(tools);
    const value = await tools.call(secretTool, askArguments, { redacted: true });
    if (value.kind !== "result" || value.isError) return player.emit(done);
    await tools.call("find_tools", { query: "issue_comment pull_request_link issue_link" });
    await tools.call("issue_comment", { number: 42, body: value.text }, { redacted: true });
    await tools.call("pull_request_link", { number: 42 });
    await tools.call("issue_link", { url: "https://github.com/acme/widget/issues/7" });
    await player.emit(done);
  },

  async "tools-forge-link"(player, tools) {
    await tools.call("find_tools", { query: "pull_request_link" });
    await tools.call("pull_request_link", { number: 42 });
    await player.emit(done);
  },

  async "tools-forge-unlink"(player, tools) {
    await tools.call("find_tools", { query: "pull_request_unlink issue_link issue_unlink" });
    await tools.call("issue_link", { number: 42 });
    await tools.call("issue_link", { url: "https://github.com/acme/widget/issues/7" });
    await tools.call("pull_request_unlink", { url: "https://github.com/acme/widget/pull/42" });
    await tools.call("pull_request_unlink", { number: 42 });
    await player.emit(done);
  },

  async "tools-forge-push"(player, tools, interrupted) {
    await tools.call("find_tools", { query: "pull_request_create" });
    const call = tools.call("pull_request_create", { title: "Publish", body: "", push: true });
    const result = await Promise.race([call, interrupted.then(() => undefined)]);
    await player.emit(result ? done : { type: "turn-ended", outcome: "interrupted" });
  },

  async "tools-forge-push-busy"(player, tools) {
    await tools.call("find_tools", { query: "pull_request_create" });
    const keys = Array.from({ length: floodRequests - 1 }, () => player.key());
    for (const key of keys)
      await player.emit({ type: "request", key, details: { kind: "question", questions } });
    await tools.call("pull_request_create", { title: "Publish", body: "", push: true });
    for (const key of keys) await player.emit({ type: "request-withdrawn", key });
    await player.emit(done);
  },

  async "tools-forge-create"(player, tools) {
    await tools.call("find_tools", { query: "pull_request_create" });
    await tools.call("pull_request_create", { title: "  Publish ", body: "", draft: true });
    await player.emit(done);
  },

  async "tools-forge-watch"(player, tools) {
    await tools.call("find_tools", { query: "pull_request_watch" });
    await tools.call("pull_request_watch", { on: true });
    await player.emit(done);
  },
  async "tools-forge-unwatch"(player, tools) {
    await tools.call("find_tools", { query: "pull_request_watch" });
    await tools.call("pull_request_watch", { on: false });
    await player.emit(done);
  },
  async "tools-forge-merge"(player, tools) {
    await tools.call("find_tools", { query: "pull_request_merge" });
    await tools.call("pull_request_merge", { number: 42, method: "squash" });
    await player.emit(done);
  },

  async "tools-forge-boundaries"(player, tools) {
    await findSecretTool(tools);
    await tools.call(secretTool, askArguments, { redacted: true });
    await tools.call("find_tools", { query: "forge" });
    await tools.call("ci_logs", { job: "23" });
    await tools.call("issue_read", { number: 42, part: "body", offset: 65532 });
    await player.emit(done);
  },

  async "tools-forge"(player, tools) {
    const listed = await tools.untilListed("issue_list");
    await tools.call("find_tools", { query: "forge" });
    await listed.done;
    await say(player, (await tools.names()).join(", "));
    await findSecretTool(tools);
    await tools.call(secretTool, askArguments, { redacted: true });
    await tools.call("issue_list");
    await tools.call("issue_list", { cursor: "stale" });
    await tools.call("issue_list", { query: "prefix" + tools.token });
    await tools.call("pull_request_list");
    for (const part of ["summary", "body", "comments"])
      await tools.call("issue_read", { number: 42, part });
    await tools.call("issue_read", { part: "comments", id: "note_1=" });
    for (const part of ["summary", "body", "threads", "commits", "checks", "files"])
      await tools.call("pull_request_read", { number: 42, part });
    await tools.call("pull_request_diff", { number: 42, path: "new" });
    await tools.call("ci_logs", { number: 42 });
    await tools.call("ci_logs", { run: "97" });
    await tools.call("ci_logs", { job: "23" });
    await tools.call("ci_logs", { job: "24" });
    await player.emit(done);
  },

  async "tools-change-settings"(player, tools) {
    await tools.call("find_tools", { query: "settings_update" });
    for (let days = 1; days <= 10; days++)
      await tools.call("settings_update", { values: { worktreeIdleDays: days } });
    await player.emit(done);
  },

  async "tools-schedules"(player, tools) {
    await tools.call("find_tools", { query: "schedule" });
    const created = await tools.call("schedule_create", {
      name: "Morning review",
      prompt: "folder",
      target: "self",
      when: { everyMinutes: 15 },
    });
    if (created.kind === "result" && !created.isError) {
      const { id } = JSON.parse(created.text) as { id: string };
      await tools.call("schedule_list", {});
      await tools.call("schedule_run_now", { id });
      await tools.call("schedule_delete", { id });
    }
    await player.emit(done);
  },

  async "tools-settings"(player, tools) {
    await tools.call("find_tools", { query: "settings" });
    await tools.call("settings_read", { names: ["branchPrefix"] });
    await tools.call("settings_update", { values: { agentSettingsAccess: "widened" } });
    await tools.call("settings_update", {
      values: { worktreeFolder: "/example", branchPrefix: "example/" },
    });
    await player.emit(done);
  },

  async "tools-browser"(player, tools) {
    await tools.call("find_tools", { query: "browser_read" });
    const read = await tools.call("browser_read", {}, { redacted: true });
    await say(player, describeOutcome(read));
    await player.emit(done);
  },

  async "tools-browser-act"(player, tools) {
    await tools.call("find_tools", { query: "browser_read browser_act" });
    const read = await tools.call("browser_read", { part: "outline" }, { redacted: true });
    let outcome = read;
    if (read.kind === "result" && !read.isError) {
      const { document, items } = JSON.parse(read.text) as {
        document: string;
        items: { ref: string; role: string }[];
      };
      const ref = items.find((item) => item.role === "button")?.ref;
      outcome = await tools.call(
        "browser_act",
        { action: "click", document, ref },
        { redacted: true },
      );
    }
    await say(player, describeOutcome(outcome));
    await player.emit(done);
  },

  async "tools-all"(player, tools) {
    for (const query of [
      "browser_read browser_act show_page ask_for_secret settings_read settings_update",
      "agent_list project_list worktree_list session_move_to_worktree",
      "session_list session_search session_read session_wait session_start",
      "session_send session_stop session_update session_set_model session_answer",
      "subagent schedule",
      "pull_request",
      "issue ci",
      "terminal queue unqueue",
    ])
      await tools.call("find_tools", { query });

    await tools.call("browser_read");
    await tools.call("browser_act", {});
    await tools.call("show_message", { text: "Hello" });
    await tools.call("keep_working", { reason: holdReason, minutes: 0 });
    await tools.call("show_page", { title: "Example", html: "<p>Hello</p>" });
    await tools.call(secretTool, {});
    for (const name of await tools.names()) {
      if (
        name === "agent_list" ||
        name === "project_list" ||
        name === "worktree_list" ||
        name.startsWith("session_") ||
        name.startsWith("settings_") ||
        name.startsWith("schedule_") ||
        name.startsWith("subagent_")
      )
        await tools.call(name, {});
      else if (
        name.startsWith("pull_request_") ||
        name.startsWith("issue_") ||
        name.startsWith("ci_")
      )
        await tools.call(name, { number: 0 });
      else if (name.startsWith("terminal_"))
        await tools.call(name, name === "terminal_create" ? { cols: 0 } : {});
    }
    await player.emit(done);
  },

  async "tools-page"(player, tools) {
    await tools.call("find_tools", { query: "show_page" });
    await tools.call("show_page", { title: "Daily totals", path: "report.html" });
    await player.emit(done);
  },

  async "tools-page-secret"(player, tools) {
    await findSecretTool(tools);
    const secret = await tools.call(secretTool, askArguments, { redacted: true });
    if (secret.kind === "result" && !secret.isError) {
      await tools.call("find_tools", { query: "show_page" });
      const title = `Report ${secret.text} ${JSON.stringify(secret.text).slice(1, -1)}`;
      await tools.call("show_page", { title, html: `<p>${title}</p>` });
      await tools.call("show_page", { title, path: "private.html" });
    }
    await player.emit(done);
  },

  async "tools-message"(player, tools) {
    const names = await tools.names();
    const shown = await tools.call("show_message", { text: toolsMessageText });
    await say(player, `Listed ${names.join(", ")}. show_message gave ${describeOutcome(shown)}`);
    await player.emit(done);
  },

  async "tools-find"(player, tools) {
    const listed = await tools.untilListed("test_lookup");
    const found = await tools.call("find_tools", { query: findQuery });
    await listed.done;
    const names = await tools.names();
    const loaded = await tools.call("test_lookup");
    await say(
      player,
      `find_tools gave ${describeOutcome(found)}\nListed ${names.join(", ")}.\ntest_lookup gave ${describeOutcome(loaded)}`,
    );
    await player.emit(done);
  },

  async "tools-find-none"(player, tools) {
    const found = await tools.call("find_tools", { query: unmatchedQuery });
    const names = await tools.names();
    await say(player, `find_tools gave ${describeOutcome(found)}\nListed ${names.join(", ")}.`);
    await player.emit(done);
  },

  async "tools-hold"(player, tools) {
    const held = await tools.call("keep_working", { reason: holdReason, minutes: 1 });
    await say(player, `keep_working gave ${describeOutcome(held)}`);
    await player.emit(done);
  },

  async "tools-release"(player, tools) {
    const released = await tools.call("keep_working", { reason: holdReason, minutes: 0 });
    await say(player, `keep_working gave ${describeOutcome(released)}`);
    await player.emit(done);
  },

  async "tools-flood"(player, tools) {
    await tools.client();
    const outcomes: CallOutcome[] = [];
    let next = 0;
    const worker = async () => {
      while (next < floodCalls) {
        const index = next++;
        outcomes[index] = await tools.call("show_message", { text: `Message ${index + 1}` });
      }
    };
    await Promise.all(Array.from({ length: floodInFlight }, worker));
    const lines = outcomes.map((outcome, index) => `${index + 1}: ${describeOutcome(outcome)}`);
    const waited = outcomes
      .map((outcome) => /Wait (\d+) second/u.exec(outcome.text)?.[1])
      .find((seconds) => seconds !== undefined);
    if (waited !== undefined) {
      await player.sleep(Number(waited) * 1000);
      const again = await tools.call("find_tools", { query: findQuery });
      lines.push(`after the wait: ${describeOutcome(again)}`);
    }
    await say(player, lines.join("\n"));
    await player.emit(done);
  },

  async "tools-bad-input"(player, tools) {
    const empty = await tools.call("show_message", {});
    const long = await tools.call("show_message", { text: "y".repeat(4001) });
    const unknown = await tools.call("no_such_tool", { text: "z" });
    await say(player, [empty, long, unknown].map((outcome) => describeOutcome(outcome)).join("\n"));
    await player.emit(done);
  },

  async "tools-stale"(player, tools) {
    const reply = await tell({ type: "keep", token: tools.token });
    const kept = typeof reply.token === "string" ? reply.token : tools.token;
    if (kept === tools.token) {
      await say(player, "Kept the token.");
      await player.emit(done);
      return;
    }
    try {
      await tools.connect(kept);
      await say(player, "The kept token was taken.");
    } catch (error) {
      const status = error instanceof StreamableHTTPError ? String(error.code) : "no status";
      await say(player, `The kept token was refused with ${status}.`);
    }
    await player.emit(done);
  },

  async "tools-wait"(player, tools) {
    await tools.client();
    void tools.call("test_wait");
    await say(player, "Waiting in the background.");
    await player.emit(done);
  },

  async "tools-wait-five"(player, tools) {
    await tools.client();
    const calls = Array.from({ length: 5 }, () => tools.call("test_wait"));
    const first = await Promise.race(calls);
    await say(player, `The first to end gave ${describeOutcome(first)}`);
    await player.emit(done);
  },

  async "tools-turn-wait"(player, tools, interrupted) {
    await tools.client();
    void tools.call("test_wait");
    const during = tools.call("test_turn_wait");
    const ended = await Promise.race([during, interrupted.then(() => undefined)]);
    if (ended === undefined) {
      await player.emit({ type: "turn-ended", outcome: "interrupted" });
      return;
    }
    await say(player, `test_turn_wait gave ${describeOutcome(ended)}`);
    await player.emit(done);
  },

  async "tools-large"(player, tools) {
    const large = await tools.call("test_large");
    await say(player, `test_large gave ${describeOutcome(large)}`);
    await player.emit(done);
  },

  async "tools-secret"(player, tools, interrupted) {
    await askAndEnd(player, tools, interrupted);
  },

  async "tools-secret-deaf"(player, tools) {
    await askAndEnd(player, tools, undefined);
  },

  async "tools-secret-twice"(player, tools) {
    await findSecretTool(tools);
    const [first, second] = await Promise.all([
      tools.call(secretTool, askArguments, { redacted: true }),
      tools.call(secretTool, askArguments, { redacted: true }),
    ]);
    await say(
      player,
      `first: ${describeOutcome(first, true)}\nsecond: ${describeOutcome(second, true)}`,
    );
    await player.emit(done);
  },

  async "tools-secret-cancel"(player, tools) {
    await findSecretTool(tools);
    const controller = new AbortController();
    const asking = tools.call(secretTool, askArguments, {
      redacted: true,
      signal: controller.signal,
    });
    await player.sleep(secretCancelAfterMs);
    controller.abort(new Error(secretCancelledMessage));
    await say(player, `${secretTool} gave ${describeOutcome(await asking, true)}`);
    await player.emit(done);
  },
};
