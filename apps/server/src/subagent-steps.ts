import { subagentLimits as limits, type Subagent } from "@whaleshark/protocol";
import { toolWords } from "./tool-words.ts";

type Fields = Readonly<Record<string, unknown>>;

function isFields(value: unknown): value is Fields {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

type Status = Subagent["status"];
type Step = NonNullable<Subagent["steps"]>[number];

export class SubagentSteps {
  #calls = new Map<string, Step>();
  #early = new Map<string, Status>();
  #omitted = new Set<string>();

  start(id: string, label: string) {
    if (this.#calls.has(id) || this.#omitted.has(id)) return false;
    const status = this.#early.get(id) ?? "running";
    this.#early.delete(id);
    this.#calls.set(id, { label, status });
    if (this.#calls.size > limits.steps) {
      const first = this.#calls.keys().next().value!;
      this.#calls.delete(first);
      this.#omitted.add(first);
      if (this.#omitted.size > 1000) this.#omitted.delete(this.#omitted.keys().next().value!);
    }
    return true;
  }

  finish(id: string, status: Status) {
    const call = this.#calls.get(id);
    if (!call) {
      if (!this.#omitted.has(id) && this.#early.size < limits.steps) this.#early.set(id, status);
      return false;
    }
    if (call.status !== "running") return false;
    call.status = status;
    return true;
  }

  snapshot(ended: boolean, clean: (label: string) => string): Pick<Subagent, "steps" | "stepsCut"> {
    if (!this.#calls.size) return {};
    return {
      steps: [...this.#calls.values()].map(({ label, status }) => ({
        label: clean(label) || "Tool",
        status: ended && status === "running" ? "stopped" : status,
      })),
      ...(this.#omitted.size && { stepsCut: true }),
    };
  }
}

function subject(verb: string, path: unknown) {
  return typeof path === "string" && path ? `${verb} ${path}` : verb;
}

export function stepLabel(name: string, input: Fields) {
  switch (name) {
    case "Read":
    case "Edit":
    case "Write":
      return subject(name, input.file_path);
    case "LS":
    case "listFiles":
      return subject("List folder", input.path);
    case "Glob":
    case "Grep":
      return subject("Search", input.path);
    case "fileChange": {
      const change: unknown = Array.isArray(input.changes) && input.changes[0];
      return subject("Edit", isFields(change) && change.path);
    }
    case "Bash":
    case "commandExecution": {
      const action: unknown = Array.isArray(input.commandActions) && input.commandActions[0];
      if (isFields(action)) {
        if (action.type === "read") return subject("Read", action.path ?? action.name);
        if (action.type === "listFiles") return subject("List folder", action.path);
        if (action.type === "search") return subject("Search", action.path);
      }
      if (typeof input.description === "string" && input.description.trim())
        return input.description;
      const simple =
        typeof input.command === "string" &&
        /^(ls|cat)(?:\s+-[a-zA-Z]+)*(?:\s+([\w./-]+))?$/u.exec(input.command.trim());
      if (simple) return subject(simple[1] === "ls" ? "List folder" : "Read", simple[2]);
      return "Run command";
    }
    default:
      return toolWords(name) ?? (name.startsWith("mcp__") ? "Use a tool" : name);
  }
}

export function readableReport(value: string) {
  const text = value.trim();
  if (text.startsWith("<task-notification>") && text.endsWith("</task-notification>")) {
    for (const field of ["result", "summary"]) {
      const start = text.indexOf(`<${field}>`);
      const end = text.lastIndexOf(`</${field}>`);
      if (start >= 0 && end > start) return text.slice(start + field.length + 2, end).trim();
    }
    return "";
  }
  return value.replace(
    /\n+agentId: [\w-]+(?: \([^\n]*\))?\s*(?:<usage>[\s\S]*<\/usage>)?\s*$/u,
    "",
  );
}
