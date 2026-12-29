import type {
  errorCode,
  ImageMediaType,
  Page,
  RequestDetails,
  Result,
  SessionHold,
} from "@whaleshark/protocol";
import { z } from "zod";
import { ExitError, exitCode } from "../exit.ts";
import { cutString } from "../item-size.ts";
import type { BrowserShares } from "../browser-shares.ts";
import type { BuildInput } from "../builds/builds.ts";
import type { ProofInput, ProofSources } from "../proofs/proofs.ts";
import type { AgentDevices } from "../devices/agent-devices.ts";
import type { Screenshots } from "../devices/screenshots.ts";
import type { Recordings } from "../recordings/recordings.ts";
import type { Terminals } from "../terminals/terminals.ts";
import type { VisualChecks } from "../visual-checks.ts";
import type { ForgeTools } from "./forge-tools.ts";
import type { Conversation } from "./session-tools.ts";
import type { PageInput } from "./show-page.ts";

export const maxNameLength = 40;
export const maxTitleLength = 60;
export const maxDescriptionLength = 1024;
export const maxSchemaBytes = 4 * 1024;
export const maxCoreTools = 6;
export const maxCoreListBytes = 8 * 1024;
export const maxResultBytes = 8 * 1024;

const namePattern = new RegExp(`^[a-z][a-z0-9_]{0,${maxNameLength - 1}}$`);
const areaPattern = /^[a-z]+(?: [a-z]+)*$/;
const maxAreaLength = 30;

export interface ApprovalAnswer {
  request: string;
  /** The id of the choice. */
  choice: string;
  allows: boolean;
}

/** What a tool can do to the sessions. Each acts on the calling session only. */
export interface ToolSessions {
  /** Throws a `MethodError` when the session has no such page or it was removed. */
  findPage(session: string, page: string): Page;
  /** Throws a `MethodError` when the session has no such page or version, or it was removed. */
  readPage(session: string, page: string, version?: number): Result<"pages.read">;
  showPage(session: string, input: PageInput, signal: AbortSignal): Promise<ToolOutcome>;
  /** Shows an app that the agent built, for the person to try. */
  offerBuild(session: string, input: BuildInput, signal: AbortSignal): Promise<ToolOutcome>;
  /** Shows finished work, for the person to look at and to mark. */
  showProof(
    session: string,
    input: ProofInput,
    signal: AbortSignal,
    sources?: ProofSources,
  ): Promise<ToolOutcome>;
  /** Adds a `notice` item to the session's timeline, committed before it returns. */
  addNotice(session: string, text: string): void;
  /** Sets the session's hold, or ends it with undefined. */
  setHold(session: string, hold: SessionHold | undefined): void;
  turnRunning(session: string): boolean;
  askForApproval(
    session: string,
    details: Extract<RequestDetails, { kind: "approval" }>,
    signal: AbortSignal,
  ): Promise<ApprovalAnswer>;
  /**
   * Raises a secret request on the session's running turn and waits for a person. The outcome is
   * the secret as its only text, or a tool error when the person refused or the request cannot
   * be raised. When the call is cancelled, the request is withdrawn.
   */
  askForSecret(
    session: string,
    details: { label: string; reason: string | null },
    signal: AbortSignal,
  ): Promise<ToolOutcome>;
}

export interface ToolCall<Input> {
  /** The id of the session whose token the call carries. */
  session: string;
  input: Input;
  /** Fires when the call is cancelled: its result is then dropped, or replaced by a tool error. */
  signal: AbortSignal;
  sessions: ToolSessions;
  browser?: BrowserShares;
  visuals?: VisualChecks;
  terminals?: Terminals;
  devices?: AgentDevices;
  screenshots?: Screenshots;
  recordings?: Recordings;
  conversation?: Conversation;
  forge?: ForgeTools;
  scrubGrant?: (text: string) => string;
  onDispatch?: (warning: string) => void;
  logDetail?: (detail: string) => void;
  started?: number;
  now: () => number;
  /** Adds tools to the calling MCP session's list, and tells the agent that its list changed. */
  load: (names: readonly string[]) => void;
}

export type ToolErrorCode = (typeof errorCode)[keyof typeof errorCode];

/**
 * A handler's answer: a text of at most 8 KiB in UTF-8, with a picture in base64 if there is one, or
 * a tool error for the agent. The picture is a JPEG unless `pictureType` says otherwise.
 */
export type ToolOutcome =
  | { text: string; picture?: string; pictureType?: ImageMediaType }
  | { error: string; code?: ToolErrorCode };

export interface ToolEntry<Input = unknown> {
  /** `^[a-z][a-z0-9_]{0,39}$`, unique in the catalogue. */
  name: string;
  /** 1 to 60 characters, for people. */
  title: string;
  /** 1 to 1,024 characters, for the agent: what the tool does, when to use it, what it returns. */
  description: string;
  /** The part of the catalogue it belongs to: lowercase words, named in `find_tools`' description. */
  area: string;
  /** Every string has a maximum length and every array a maximum count; at most 4 KiB as JSON Schema. */
  input: z.ZodType<Input>;
  invalidInput?: string;
  /** Listed from the start. */
  core: boolean;
  /** True for tools that change something. The adapter's mode decides whether to ask the user. Full access does not ask. */
  askFirst: boolean;
  /**
   * The tool asks the person itself in the modes `ask` and `accept-edits`, so an adapter lets its
   * calls through in those modes instead of asking a second time.
   */
  asksPerson?: boolean;
  /** Runs only while the session has a running turn. */
  needsTurn: boolean;
  run(call: ToolCall<Input>): ToolOutcome | Promise<ToolOutcome>;
}

export function defineTool<Input>(entry: ToolEntry<Input>): ToolEntry {
  return entry as unknown as ToolEntry;
}

export interface ListedTool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
}

/** The length bounds count code points, as in JSON Schema. */
export function textInput(max: number, min: 0 | 1 = 1) {
  return z
    .string()
    .min(min)
    .superRefine((text, context) => {
      if (text.length > 2 * max || characters(text) > max)
        context.addIssue({ code: "too_big", origin: "string", maximum: max, inclusive: true });
    })
    .meta({ maxLength: max });
}

export function characters(text: string): number {
  let count = 0;
  for (const _ of text) count++;
  return count;
}

const inputSchemas = new WeakMap<z.ZodType, ListedTool["inputSchema"]>();

function inputSchemaOf({ input }: ToolEntry): ListedTool["inputSchema"] {
  const known = inputSchemas.get(input);
  if (known) return known;
  const { $schema: _, ...inputSchema } = z.toJSONSchema(input, { io: "input" });
  inputSchemas.set(input, inputSchema);
  return inputSchema;
}

export function listed(entry: ToolEntry): ListedTool {
  const { name, title, description } = entry;
  return { name, title, description, inputSchema: inputSchemaOf(entry) };
}

export function encodedBytes(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value));
}

function unboundedProblem(schema: unknown, path: string): string | undefined {
  if (typeof schema !== "object" || schema === null) return undefined;
  const node = schema as Record<string, unknown>;
  const types = Array.isArray(node.type) ? node.type : [node.type];
  if (types.includes("string") && typeof node.maxLength !== "number") {
    return `the string at ${path} has no maximum length`;
  }
  if (types.includes("array") && typeof node.maxItems !== "number") {
    return `the array at ${path} has no maximum count`;
  }
  for (const [key, value] of Object.entries(node)) {
    const children = Array.isArray(value) ? value : [value];
    for (const [index, child] of children.entries()) {
      const found = unboundedProblem(
        child,
        Array.isArray(value) ? `${path}/${key}/${index}` : `${path}/${key}`,
      );
      if (found !== undefined) return found;
    }
  }
  return undefined;
}

function entryProblem(entry: ToolEntry): string | undefined {
  if (!namePattern.test(entry.name)) {
    return `its name is not 1 to ${maxNameLength} lowercase ASCII letters, digits and underscores starting with a letter`;
  }
  const title = characters(entry.title);
  if (title < 1 || title > maxTitleLength)
    return `its title is not 1 to ${maxTitleLength} characters`;
  const description = characters(entry.description);
  if (description < 1 || description > maxDescriptionLength) {
    return `its description is not 1 to ${maxDescriptionLength} characters`;
  }
  if (entry.area.length > maxAreaLength || !areaPattern.test(entry.area)) {
    return `its area is not 1 to ${maxAreaLength} characters of lowercase words`;
  }
  let schema: Record<string, unknown>;
  try {
    schema = inputSchemaOf(entry);
  } catch (error) {
    return `its input cannot be written as JSON Schema: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (schema.type !== "object") return "its input is not an object";
  if (encodedBytes(schema) > maxSchemaBytes)
    return `its input's JSON Schema is over ${maxSchemaBytes} bytes`;
  const unbounded = unboundedProblem(schema, "");
  return unbounded === undefined ? undefined : `in its input, ${unbounded}`;
}

/** Why the entries cannot be served, naming the first entry that breaks a rule, or undefined. */
export function catalogueProblem(entries: readonly ToolEntry[]): string | undefined {
  const names = new Set<string>();
  for (const entry of entries) {
    const label = `The tool ${namePattern.test(entry.name) ? entry.name : JSON.stringify(cutString(entry.name, maxNameLength))}`;
    const problem = entryProblem(entry);
    if (problem !== undefined) return `${label} is not valid: ${problem}`;
    if (names.has(entry.name)) return `${label} is not valid: another tool has its name`;
    names.add(entry.name);
  }
  const core = entries.filter((entry) => entry.core);
  if (core.length > maxCoreTools) {
    return `The catalogue's core has ${core.length} tools, more than ${maxCoreTools}: ${core.map((entry) => entry.name).join(", ")}`;
  }
  const coreBytes = encodedBytes({ tools: core.map(listed) });
  if (coreBytes > maxCoreListBytes) {
    return `The catalogue's core lists in ${coreBytes} bytes, more than ${maxCoreListBytes}`;
  }
  return undefined;
}

export class Catalogue {
  readonly entries: ReadonlyMap<string, ToolEntry>;
  readonly core: readonly ToolEntry[];
  readonly preAllowed: readonly string[];
  readonly asksPerson: readonly string[];
  readonly maxResultBytes: number;
  #listings: ReadonlyMap<string, ListedTool>;

  /** Throws an ExitError with code 1 naming the entry when an entry breaks a rule. */
  constructor(entries: readonly ToolEntry[], resultBytes = maxResultBytes) {
    this.maxResultBytes = resultBytes;
    const problem = catalogueProblem(entries);
    if (problem !== undefined) throw new ExitError(exitCode.failed, problem);
    this.entries = new Map(entries.map((entry) => [entry.name, entry]));
    this.core = entries.filter((entry) => entry.core);
    this.preAllowed = entries.filter((entry) => !entry.askFirst).map((entry) => entry.name);
    this.asksPerson = entries.filter((entry) => entry.asksPerson).map((entry) => entry.name);
    this.#listings = new Map(entries.map((entry) => [entry.name, listed(entry)]));
  }

  listing(name: string): ListedTool | undefined {
    return this.#listings.get(name);
  }
}
