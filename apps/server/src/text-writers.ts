import type { AgentAdapter, TitleOptions } from "./adapter.ts";
import { GivenSecrets } from "./given-secrets.ts";
import { gitTextInstructions, gitTextRules } from "./git-text-rules.ts";
import type { Live } from "./live-session.ts";
import { MethodError } from "./method-error.ts";
import { unavailablePullRequestText } from "./session-errors.ts";
import type { SessionsOptions } from "./sessions.ts";
import type { CleanUpResult, TitleQueue } from "./title-queue.ts";

type Settings = Pick<
  SessionsOptions,
  | "titleWriter"
  | "shortWriter"
  | "titleInstructions"
  | "containsToken"
  | "titleApi"
  | "writerChecks"
  | "variables"
  | "projectVariables"
  | "gitText"
  | "log"
>;

type Operation = "title" | "branchName" | "pullRequestText" | "commitText" | "cleanUp";

interface WritingSessions {
  titles: TitleQueue;
  adapter(id: string): AgentAdapter | undefined;
  live(id: string): Pick<Live, "record" | "secrets">;
  firstRequest(id: string): string;
  /** The secrets that were given to any session in memory. */
  secrets(): Iterable<GivenSecrets>;
  now(): number;
}

function operationOf(
  adapter: AgentAdapter,
  operation: Operation,
  instructions: string,
): AgentAdapter["title"] {
  switch (operation) {
    case "title": {
      const write = adapter.title?.bind(adapter);
      return write && ((options) => write(instructions ? { ...options, instructions } : options));
    }
    case "cleanUp": {
      const write = adapter.cleanUp?.bind(adapter);
      if (!write || !instructions) return write;
      return (options) => write({ ...options, cleanUpInstructions: instructions });
    }
    case "branchName": {
      const write = adapter.branchName?.bind(adapter);
      return write && ((options) => write({ ...options, instructions }));
    }
    case "pullRequestText":
    case "commitText": {
      const write = adapter[operation]?.bind(adapter);
      return (
        write && ((options) => write(instructions ? { ...options, added: instructions } : options))
      );
    }
  }
}

/** Writes short texts, such as titles and commit messages, with the agent or service chosen for that. */
export class TextWriters {
  readonly #options: Settings;
  readonly #sessions: WritingSessions;

  constructor(options: Settings, sessions: WritingSessions) {
    this.#options = options;
    this.#sessions = sessions;
  }

  safe(text: string, agent?: string, project?: string) {
    if (agent || project) {
      const stored = new GivenSecrets();
      try {
        const agentValues = agent ? this.#options.variables?.(agent) : undefined;
        const projectValues = project ? this.#options.projectVariables?.(project) : undefined;
        stored.addVariables(0, [
          ...(agentValues?.secrets ?? []),
          ...(projectValues?.secrets ?? []),
        ]);
      } catch {
        return false;
      }
      if (stored.scrub(text) !== text) return false;
    }
    for (const secrets of this.#sessions.secrets()) if (secrets.scrub(text) !== text) return false;
    return true;
  }

  title(agent: string, project: string) {
    const instructions = this.#options.titleInstructions?.(project);
    const custom = !!instructions?.trim();
    const writer = this.#writer(agent, project, "title", custom ? instructions : undefined);
    return writer && { ...writer, custom };
  }

  #writer(
    agent: string | undefined,
    project: string | undefined,
    operation: Operation,
    instructions = "",
  ) {
    const override =
      operation === "title"
        ? undefined
        : this.#options.shortWriter?.(
            operation === "cleanUp" ? "dictationWriter" : "gitTextWriter",
          );
    const api = override && "api" in override ? override : undefined;
    const choice = override
      ? "api" in override
        ? "api"
        : override
      : this.#options.titleWriter?.();
    const id = choice === "api" ? undefined : (choice?.agent ?? agent);
    const different = choice === "api" || id !== agent;
    const safe = (text: string) =>
      operation === "cleanUp"
        ? this.safe(text, agent, project) &&
          (!id || id === agent || this.safe(text, id)) &&
          !this.#options.containsToken?.(text) &&
          !(this.#options.titleApi?.key && text.includes(this.#options.titleApi.key))
        : !different || this.safe(text, agent, project);
    const safeInstructions = () => {
      if (!instructions) return true;
      if (operation === "cleanUp") return safe(instructions);
      if (operation !== "title") return !choice || safe(instructions);
      const key = this.#options.titleApi?.key;
      return (
        !(key && instructions.includes(key)) &&
        !this.#options.containsToken?.(instructions) &&
        this.safe(instructions, agent, project) &&
        (!id || id === agent || this.safe(instructions, id))
      );
    };
    const instructionsAllowed = operation !== "title" || safeInstructions();
    if (choice === "api") {
      const write = instructionsAllowed
        ? this.#options.titleApi?.writer(operation, instructions, api?.model)
        : undefined;
      const title = async ({ text, signal }: TitleOptions) => {
        signal.throwIfAborted();
        if (!write || !safe(text) || !safeInstructions()) throw new Error();
        try {
          return await write(text, signal);
        } catch (error) {
          if (error instanceof MethodError && !signal.aborted) this.#options.log(error.message);
          throw error;
        }
      };
      return { id: undefined, title, safe, different: true, instructionsAllowed };
    }
    if (!id) return;
    const adapter = this.#sessions.adapter(id);
    if (!adapter) return;
    const write = operationOf(adapter, operation, instructions);
    if (!write) return;
    const title = async (options: TitleOptions) => {
      if (choice) {
        const { env, clean, signal } = options;
        signal.throwIfAborted();
        const check = await Promise.race([
          new Promise<never>((_, reject) => {
            signal.addEventListener("abort", () => reject(signal.reason), { once: true });
          }),
          this.#options.writerChecks?.get(adapter) ?? adapter.check({ env, clean, signal }),
        ]);
        signal.throwIfAborted();
        if (check.state !== "ready" || !safe(options.text)) throw new Error();
      }
      if (!safeInstructions()) throw new Error();
      const request = {
        ...options,
        ...(choice?.model && { model: choice.model }),
        ...(choice?.thinkingLevel && { thinkingLevel: choice.thinkingLevel }),
      };
      return write(request);
    };
    return { id, title, safe, different, instructionsAllowed };
  }

  dictation(agent?: string, project?: string, instructions = "") {
    const writer = this.#writer(agent, project, "cleanUp", instructions);
    if (!writer) return;
    const { safe } = writer;
    return {
      safe,
      submit: (
        text: string,
        sent: number,
        signal: AbortSignal,
        complete: (result: CleanUpResult) => void,
        finishDeadline = Infinity,
      ) =>
        this.#sessions.titles.cleanUp(
          text,
          sent,
          writer.title,
          { signal, safe, complete, finishDeadline },
          writer.id,
        ),
    };
  }

  pullRequest(session: string) {
    const writer = this.#git(session, "pullRequestText");
    if (!writer.offered()) throw unavailablePullRequestText();
    return writer;
  }

  commit(session: string) {
    return this.#git(session, "commitText");
  }

  #git(session: string, operation: "pullRequestText" | "commitText") {
    const { record, secrets } = this.#sessions.live(session);
    const { agent, title, worktree, project } = record;
    const rules = this.#options.gitText?.(project) ?? gitTextRules(undefined, {});
    let redacted = false;
    return {
      rules,
      title,
      worktree: worktree?.folder,
      request: this.#sessions.firstRequest(session),
      offered: () => !!this.#writer(agent, project, operation),
      scrub: (text: string) => {
        const clean = secrets.scrub(text);
        redacted ||= clean !== text;
        return clean;
      },
      /** With `filled`, the text holds a template to fill in. */
      write: (text: string, startedAt: number, filled = false) => {
        const instructions = gitTextInstructions(operation, rules, filled);
        const writer = this.#writer(agent, project, operation, instructions);
        if (!writer) {
          if (operation === "pullRequestText") throw unavailablePullRequestText();
          return Promise.resolve(undefined);
        }
        if (
          (writer.different && redacted) ||
          !writer.safe(text) ||
          !this.safe(rules.rules, agent, project)
        )
          return Promise.resolve(undefined);
        const kind = operation === "commitText" ? "commit" : "pull_request";
        return this.#sessions.titles.gitText(kind, text, startedAt, writer.title, writer.id);
      },
    };
  }

  /** Undefined without an answer, also when the agent cannot name a branch. It never rejects. */
  async branchName(
    agent: string,
    project: string,
    hint: string,
    instructions: string,
    signal: AbortSignal,
  ) {
    const writer = this.#writer(agent, project, "branchName", instructions);
    if (!writer || !writer.safe(hint) || !writer.safe(instructions)) return undefined;
    return this.#sessions.titles.branchName(
      hint,
      this.#sessions.now(),
      writer.title,
      signal,
      writer.id,
    );
  }
}
