import type { AgentModel, FileChange, Limits, PermissionMode, Tool } from "@whaleshark/protocol";
import type { AgentSkills } from "./skills/folders.ts";
import type { AgentAdapter, AgentInstall, Usage } from "./adapter.ts";
import type { AgentEnvironment } from "./agent-environment.ts";
import type { LimitsExchange } from "./limits-exchange.ts";
import type { TextCleaner } from "./clean-text.ts";
import type { OpeningHooks } from "./acp-opening.ts";
import type { ProgramRunOptions, Version } from "./agent-versions.ts";

/**
 * Merged from a `tool_call` and every `tool_call_update` after it, with each text cut to the item
 * limits.
 */
export interface AcpToolCall {
  readonly title: string;
  readonly name: string | null;
  readonly kind: string | null;
  readonly status: "pending" | "in_progress" | "completed" | "failed";
  readonly input: {
    readonly json: string | null;
    /** A string `command`, or an array of strings joined with spaces. */
    readonly command: string | null;
    /** A string `query`, else a string `pattern`. */
    readonly query: string | null;
    readonly url: string | null;
  };
  /** `rawOutput` as JSON, and its integer `exitCode` or `exit_code`. */
  readonly output: { readonly json: string | null; readonly exitCode: number | null };
  /** The text of the `content` blocks joined with line breaks, an image as `[image]`; null when there are none. */
  readonly text: string | null;
  readonly changes: readonly FileChange[];
  /** The first location's path. */
  readonly path: string | null;
}

/**
 * Returns a tool within the item model, or undefined to keep `mapped`. It holds no state. An item
 * can change from other to a specific tool kind once.
 */
export type AcpToolHook = (call: AcpToolCall, mapped: Tool) => Tool | undefined;

/** Run without a shell. `signedIn` and `signedOut` are exit codes. */
export interface AcpSignInCheck {
  readonly args: readonly string[];
  readonly signedIn: readonly number[];
  readonly signedOut: readonly number[];
}

export interface AcpSignIn {
  /** Whether the agent can use an account or a key, or undefined where the program cannot say. */
  readonly known: boolean | undefined;
  /** What a person should know of it, for an agent that is not signed out. */
  readonly note?: string;
}

export type AcpCommand = (args: readonly string[], exchange?: LimitsExchange) => Promise<string>;

export interface AcpHooks {
  readonly custom?: boolean;
  readonly setup?: {
    install?: AgentInstall;
    signIn?: { args: readonly string[] };
  };
  /** A lowercase ASCII word of 1 to 64 characters. */
  readonly id: string;
  readonly name: string;
  /**
   * The program's file name, found in the folders of `PATH`, then `~/.local/bin`, then `folders`.
   */
  readonly program: { readonly file: string; readonly folders?: readonly string[] };
  readonly args: readonly string[];
  readonly minimumVersion: string;
  /** Absent: `--version`, and the first `X.Y.Z` it prints. */
  readonly readVersion?: (run: ProgramRunOptions) => Promise<Version | undefined>;
  /** Without any of the next three, the check reports `ready` once the version is good. */
  readonly signedIn?: AcpSignInCheck;
  /** What the reply to `initialize` says of the sign-in. */
  readonly initializeSignedIn?: (reply: unknown) => AcpSignIn;
  /** It may throw. */
  readonly headlessSignedIn?: (run: AcpCommand, env: AgentEnvironment) => Promise<AcpSignIn>;
  /**
   * The authentication method to call `authenticate` with after `initialize`. It uses only the
   * stored sign-in, opens no browser and asks nothing. Absent: `authenticate` is never called.
   */
  readonly authMethod?: string;
  readonly authMeta?: Readonly<Record<string, unknown>>;
  readonly opening?: OpeningHooks;
  readonly clientMeta?: Readonly<Record<string, unknown>>;
  readonly clientAccepted?: (meta: unknown) => boolean;
  /** Only for agents that add HTTP servers without replacing or merging user settings, even on name collisions. */
  readonly tools?: boolean;
  readonly uniqueServerName?: boolean;
  readonly listToolsOnce?: boolean;
  readonly relayedServers?: boolean;
  readonly toolArgs?: readonly string[];
  readonly serverAvailable?: (name: string) => boolean;
  /** Identifies an injected source from the permission call's verified metadata. */
  readonly mcpTool?: (
    call: Readonly<Record<string, unknown>>,
  ) => { server: string; tool: string } | undefined;
  readonly titleModel?: { model: string; level: string | null };
  readonly titleSetup?: { args: readonly string[]; settings: Readonly<Record<string, unknown>> };
  /** Requires session/delete. Without this, forget must remove even a prompted title session. */
  readonly titleDelete?: boolean;
  readonly models?: boolean;
  readonly initializeModels?: (reply: unknown, clean: TextCleaner) => AgentModel[];
  readonly headlessModels?: (
    run: AcpCommand,
    clean: TextCleaner,
    inspect: Set<string>,
  ) => Promise<AgentModel[]>;
  readonly inspectLevels?: boolean;
  readonly reopenMode?: AgentAdapter["reopenMode"];
  readonly sessionModelDefaults?: boolean;
  readonly defaults?: { model: string; level: (model: string) => string | null | undefined };
  readonly forget?: {
    args: readonly string[];
    accepts: (id: string) => boolean;
    afterExit?: { notFound: (id: string) => string };
  };
  readonly compactCommand?: string;
  readonly promptTokens?: (
    result: unknown,
    sessionId: string,
  ) => (Omit<Usage<number>, "cost"> & { model: string | null }) | undefined;
  readonly reportsCost?: boolean;
  readonly promptUsage?: (
    result: unknown,
    model: string | null,
  ) => (Omit<Usage<number>, "cost"> & { model: string | null }) | undefined;
  readonly limitsEnv?: Readonly<Record<string, string>>;
  readonly readLimits?: (run: AcpCommand, signal: AbortSignal) => Promise<Limits>;
  readonly limitStop?: (error: {
    code: number;
    data: unknown;
  }) => { resetsAt: number | null } | null;
  readonly contextUsage?: boolean;
  readonly commands?: boolean;
  readonly skills?: AgentSkills;
  readonly hiddenCommands?: readonly string[];
  readonly images?: boolean;
  readonly files?: boolean;
  readonly steer?: {
    metadata(token: string): Record<string, unknown>;
    receipt(update: Readonly<Record<string, unknown>>): string | undefined;
  };
  readonly commandField?: string;
  readonly omitInputFields?: readonly string[];
  readonly tool?: AcpToolHook;
  /**
   * What the program itself says in a whole chunk of the agent's text: something that nobody needs
   * to read, or that the model gave no answer. Undefined for the model's own words.
   */
  readonly programSays?: (chunk: string) => "aside" | "no-answer" | undefined;
  /**
   * The agent's mode selected in full access: the one that asks least while still asking before it
   * runs a command. Absent: the agent's mode is left as it starts.
   */
  readonly fullAccessBase?: string;
  readonly referenceOnPrompt?: boolean;
  readonly permissionOption?: {
    id: string;
    values: Partial<Record<PermissionMode, string>>;
  };
  readonly modes?: Partial<Record<PermissionMode, string>>;
  /** Returning false for an empty list means the session must supply its own policy evidence. */
  readonly modeAllowed?: (
    mode: PermissionMode,
    configOptions: readonly unknown[],
    confirmed?: boolean,
  ) => boolean;
  readonly untrusted?:
    | "refuse"
    | {
        args: readonly string[];
        settings: Readonly<Record<string, unknown>>;
      };
}
