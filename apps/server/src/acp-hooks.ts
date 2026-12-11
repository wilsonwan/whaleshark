import type { FileChange, Tool } from "@whaleshark/protocol";
import type { ProgramRunOptions, Version } from "./agent-versions.ts";

/**
 * What the adapter keeps of one tool call, merged from its `tool_call` and every
 * `tool_call_update`. Every text is already cut to the item limits.
 */
export interface AcpToolCall {
  readonly title: string;
  readonly name: string | null;
  /** ACP's tool kind as the agent sent it, or null when it sent none. */
  readonly kind: string | null;
  readonly status: "pending" | "in_progress" | "completed" | "failed";
  /** `rawInput` as JSON, and the strings the mapping reads from it. */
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
  /** One change per `diff` in `content`, in order. */
  readonly changes: readonly FileChange[];
  /** The first location's path. */
  readonly path: string | null;
}

/**
 * Refines how one tool call maps: it returns a tool within the item model, or undefined to keep
 * the generic mapping. It reads only what it is given and holds nothing.
 */
export type AcpToolHook = (call: AcpToolCall, mapped: Tool) => Tool | undefined;

/** A sign-in check: run without a shell, and read only by its exit code. */
export interface AcpSignInCheck {
  readonly args: readonly string[];
  readonly signedIn: readonly number[];
  readonly signedOut: readonly number[];
}

/** Everything particular to one ACP agent. The generic adapter reads it and names no agent. */
export interface AcpHooks {
  /** A lowercase ASCII word of 1 to 64 characters. */
  readonly id: string;
  /** The display name, used in every text for people and as the `author` of `agent` items. */
  readonly name: string;
  /**
   * The program's file name, found in the folders of `PATH`, then `~/.local/bin`, then `folders`.
   */
  readonly program: { readonly file: string; readonly folders?: readonly string[] };
  /** The arguments that start the program as an ACP agent over standard input and output. */
  readonly args: readonly string[];
  /** Its key in the minimum versions. */
  readonly minimumVersion: string;
  /** Absent: `--version`, and the first `X.Y.Z` it prints. */
  readonly readVersion?: (run: ProgramRunOptions) => Promise<Version | undefined>;
  /** Absent: the check reports `ready` once the version is good. */
  readonly signedIn?: AcpSignInCheck;
  /**
   * The authentication method to call `authenticate` with after `initialize`. It uses only the
   * stored sign-in, opens no browser and asks nothing. Absent: `authenticate` is never called.
   */
  readonly authMethod?: string;
  readonly tool?: AcpToolHook;
  /**
   * The agent's mode selected in full access: the one that asks least while still asking before it
   * runs a command. Absent: the agent's mode is left as it starts.
   */
  readonly fullAccessBase?: string;
}
