import { appendFileSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import type { Fields } from "./codex-stand-in-scripts.ts";

const luna = "gpt-6-luna";
const model = (model: string, levels: string[]) => ({
  model,
  displayName: model,
  defaultReasoningEffort: "high",
  supportedReasoningEfforts: levels.map((reasoningEffort) => ({ reasoningEffort })),
});

export async function playWriter(args: string[]) {
  const mode = process.env.WRITER_MODE;
  const folder = process.cwd();
  const report = (entry: Fields) =>
    appendFileSync(join(homedir(), "codex-writer"), JSON.stringify(entry) + "\n");
  const send = (message: Fields) => process.stdout.write(JSON.stringify(message) + "\n");
  const notify = (method: string, params: Fields) => send({ method, params });
  const turn = { id: "turn", status: "completed", items: [] };
  report({
    pid: process.pid,
    args,
    folder,
    files: readdirSync(folder),
    mode: statSync(folder).mode & 0o777,
    writer: process.env.WRITER,
    remote: process.env.CODEX_INTERNAL_APP_SERVER_REMOTE_CONTROL_DISABLED,
    log: process.env.RUST_LOG,
  });
  for await (const line of createInterface({ input: process.stdin })) {
    const { method, id, params } = JSON.parse(line) as {
      method: string;
      id: number;
      params: Fields;
    };
    if (method === "initialized") continue;
    const { input, ...settings } = params;
    report({ method, ...settings });
    if (mode === method) continue;
    switch (method) {
      case "initialize":
        send({ id, result: {} });
        break;
      case "model/list":
        send({
          id,
          result: {
            data: [
              model("other", ["minimal", "high"]),
              ...(mode === "missing" ? [] : [model(luna, ["medium", "low", "high"])]),
            ],
            nextCursor: null,
          },
        });
        break;
      case "thread/start":
        send({
          id,
          result: {
            model: mode === "substitute" ? "other" : params.model,
            modelProvider: "openai",
            reasoningEffort:
              mode === "effort" ? "high" : (params.config as Fields).model_reasoning_effort,
            instructionSources: [],
            isolatedDynamicTools: mode !== "unsafe" && params.isolatedDynamicTools,
            thread: { id: "isolated", path: null, ephemeral: mode !== "saved" && params.ephemeral },
          },
        });
        break;
      case "turn/start": {
        const [{ text }] = input as { text: string }[];
        const { message } = JSON.parse(text) as { message: string };
        notify("thread/settings/updated", {
          threadSettings: {
            model: params.model,
            modelProvider: "openai",
            effort: mode === "changed-effort" ? "high" : params.effort,
          },
        });
        send({ id, result: { turn: { id: turn.id } } });
        if (mode === "retry" || mode === "retrying") {
          notify("error", { willRetry: true });
          if (mode === "retrying") {
            report({ retrying: true });
            break;
          }
        }
        if (mode === "tool")
          notify("rawResponseItem/completed", { item: { type: "function_call" } });
        else if (mode === "command") notify("item/started", { item: { type: "commandExecution" } });
        else if (mode === "command-approval")
          send({
            id: 8,
            method: "item/commandExecution/requestApproval",
            params: { command: "echo test" },
          });
        else if (mode === "permission" || mode === "form" || mode === "unknown")
          send({
            id: 8,
            method:
              mode === "permission"
                ? "item/permissions/requestApproval"
                : mode === "form"
                  ? "item/tool/requestUserInput"
                  : "other/request",
            params: {},
          });
        else if (mode === "failed")
          notify("error", { willRetry: false, error: { message: "private failure" } });
        else {
          notify("rawResponseItem/completed", { item: { type: "configuration_update" } });
          const answer = (text: string) =>
            notify("item/completed", {
              turnId: turn.id,
              item: { type: "agentMessage", phase: "final_answer", text },
            });
          if (mode !== "mark") answer("Task " + message);
          if (mode === "mark" || mode === "after-title")
            answer('::browser-complete{title="Checked the timetable"}');
          notify("turn/completed", { turn });
        }
        break;
      }
      default:
        throw new Error("Unexpected writer request");
    }
  }
}
