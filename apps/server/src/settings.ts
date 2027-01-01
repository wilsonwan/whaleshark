import { z } from "zod";
import type { DatabaseSync } from "node:sqlite";
import {
  archiveAfterMergeSchema,
  agentSettingsAccessSchema,
  agentAnswerScopeSchema,
  agentDetailsSchema,
  agentPreferencesSchema,
  quickRepliesSchema,
  usageSourcesSchema,
  errorCode,
  followedSettings,
  isFollowedSetting,
  partsOfSetting,
  settingOfParts,
  settingsUpdateParamsSchema,
  windowsShellSchema,
  effectiveShell,
  type WindowsShells,
  type Approval,
  subagentSettings,
  branchInstructionsSchema,
  branchNamingSchema,
  branchPrefixSchema,
  displayIconSchema,
  displayNameSchema,
  defaultBranchPrefix,
  maxSettingsBytes,
  onlyModelsSchema,
  permissionModeSchema,
  priceOverridesSchema,
  modelAliasesSchema,
  projectTrustSchema,
  newSessionAgentUpdateSchema,
  titleWriterUpdateSchema,
  shortTextWriterUpdateSchema,
  titleInstructionsSchema,
  titleApiSchema,
  gitTextRulesSchema,
  gitTextStyleSchema,
  settingsEntityId,
  type FollowedSetting,
  type SavedSetting,
  type NewSessionAgent,
  type ParsedParams,
  type SettingsValues,
  projectsFolderSchema,
  worktreeFolderSchema,
} from "@whaleshark/protocol";
import { previewJson } from "./given-secrets.ts";
import { hostPathError, nativePlatform } from "./host-paths.ts";
import { MethodError } from "./method-error.ts";
import type { AgentAdapter } from "./adapter.ts";
import { withChangedSettings } from "./changed-entries.ts";
import type { Directory } from "./directory.ts";
import type { SavedSettings } from "./saved-settings/index.ts";
import { inTransaction } from "./session-store.ts";

export const defaultSubagentSettings = {
  subagentDepth: 4,
  subagentsRunning: 4,
  subagentFailures: 3,
};

export const defaultSettings: SettingsValues = {
  ...defaultSubagentSettings,
  continueAfterLimit: false,
  snoozeUntilLimit: false,
  worktreeSweep: false,
  worktreeIdleDays: 14,
  defaultPermissionMode: "full-access",
  defaultProjectTrust: "ask",
  newSessionAgent: null,
  titleWriter: null,
  titleInstructions: "",
  worktreeFolder: null,
  projectsFolder: null,
  branchPrefix: defaultBranchPrefix,
  branchNaming: "prefix",
  branchInstructions: "",
  gitTextStyle: "repository",
  gitTextRules: "",
  pullRequestTemplate: true,
  dropAgentCredit: false,
  gitAutoPull: false,
  agentBrowserAccess: true,
  allowPortForwardStreams: true,
  discoverSessionPorts: true,
  agentSettingsAccess: "default",
  agentAnswerScope: "started",
  agentPreferences: {},
  onlyModels: {},
  agentDetails: {},
  quickReplies: {},
  usageSources: {},
  promptSuggestions: true,
  keepAwake: true,
  keepRecord: true,
  archiveAfterMerge: "off",
  archiveInactive: false,
  archiveIdleDays: 7,
  archiveKeepPullRequests: false,
  archiveOnClose: false,
  updateByItself: true,
  updateAgents: false,
  checkAgentUpdates: true,
};

interface ValueSchema<T> {
  safeParse(value: unknown): { success: true; data: T } | { success: false };
}

const valueSchemas: { [Name in keyof SettingsValues]-?: ValueSchema<SettingsValues[Name]> } = {
  defaultPermissionMode: permissionModeSchema,
  defaultProjectTrust: projectTrustSchema,
  newSessionAgent: newSessionAgentUpdateSchema.nullable(),
  titleWriter: titleWriterUpdateSchema.nullable(),
  gitTextWriter: shortTextWriterUpdateSchema.nullable(),
  dictationWriter: shortTextWriterUpdateSchema.nullable(),
  titleInstructions: titleInstructionsSchema,
  titleApi: titleApiSchema.nullable(),
  worktreeFolder: worktreeFolderSchema.nullable(),
  projectsFolder: projectsFolderSchema.nullable(),
  branchPrefix: branchPrefixSchema,
  branchNaming: branchNamingSchema,
  branchInstructions: branchInstructionsSchema,
  gitTextStyle: gitTextStyleSchema,
  gitTextRules: gitTextRulesSchema,
  pullRequestTemplate: z.boolean(),
  dropAgentCredit: z.boolean(),
  gitAutoPull: z.boolean(),
  displayName: displayNameSchema,
  displayIcon: displayIconSchema,
  priceOverrides: priceOverridesSchema,
  modelAliases: modelAliasesSchema,
  ...subagentSettings,
  continueAfterLimit: z.boolean(),
  archiveAfterMerge: archiveAfterMergeSchema,
  archiveInactive: z.boolean(),
  archiveIdleDays: z.int().min(1).max(365),
  archiveKeepPullRequests: z.boolean(),
  archiveOnClose: z.boolean(),
  snoozeUntilLimit: z.boolean(),
  prepareWorktrees: z.boolean(),
  worktreeSweep: z.boolean(),
  worktreeIdleDays: z.int().min(1).max(365),
  windowsShell: windowsShellSchema,
  agentBrowserAccess: z.boolean(),
  allowPortForwardStreams: z.boolean(),
  discoverSessionPorts: z.boolean(),
  agentSettingsAccess: agentSettingsAccessSchema,
  agentAnswerScope: agentAnswerScopeSchema,
  agentPreferences: agentPreferencesSchema,
  onlyModels: onlyModelsSchema,
  agentDetails: agentDetailsSchema,
  quickReplies: quickRepliesSchema,
  usageSources: usageSourcesSchema,
  promptSuggestions: z.boolean(),
  keepAwake: z.boolean(),
  keepRecord: z.boolean(),
  updateByItself: z.boolean(),
  updateAgents: z.boolean(),
  checkAgentUpdates: z.boolean(),
};

const unloggedValues: ReadonlySet<keyof SettingsValues> = new Set([
  "worktreeFolder",
  "projectsFolder",
  "branchPrefix",
  "branchInstructions",
  "titleInstructions",
  "gitTextRules",
  "displayName",
  "displayIcon",
  "priceOverrides",
  "modelAliases",
  "agentPreferences",
  "onlyModels",
  "agentDetails",
  "titleApi",
]);

const names = Object.keys(valueSchemas) as (keyof SettingsValues)[];

const hour = 60 * 60 * 1000;
type Name = keyof SettingsValues;
type Update = ParsedParams<"settings.update">;
type Values = Omit<Update, "scope">;
type Rule =
  | { access: "agent"; confirm: boolean }
  | { access: "widenable"; confirm: true }
  | { access: "person"; confirm: false };

const settingAccess: Record<Name, Rule> = {
  branchPrefix: { access: "agent", confirm: false },
  branchNaming: { access: "agent", confirm: false },
  branchInstructions: { access: "agent", confirm: true },
  gitTextStyle: { access: "agent", confirm: true },
  gitTextRules: { access: "agent", confirm: true },
  pullRequestTemplate: { access: "agent", confirm: true },
  gitAutoPull: { access: "person", confirm: false },
  dropAgentCredit: { access: "agent", confirm: true },
  displayName: { access: "agent", confirm: true },
  displayIcon: { access: "agent", confirm: true },
  modelAliases: { access: "person", confirm: false },
  priceOverrides: { access: "agent", confirm: false },
  worktreeIdleDays: { access: "agent", confirm: false },
  newSessionAgent: { access: "agent", confirm: true },
  titleWriter: { access: "person", confirm: false },
  gitTextWriter: { access: "person", confirm: false },
  dictationWriter: { access: "person", confirm: false },
  titleInstructions: { access: "person", confirm: false },
  titleApi: { access: "person", confirm: false },
  worktreeFolder: { access: "agent", confirm: true },
  projectsFolder: { access: "person", confirm: false },
  prepareWorktrees: { access: "person", confirm: false },
  worktreeSweep: { access: "agent", confirm: true },
  continueAfterLimit: { access: "agent", confirm: true },
  archiveAfterMerge: { access: "person", confirm: false },
  archiveInactive: { access: "person", confirm: false },
  archiveIdleDays: { access: "person", confirm: false },
  archiveKeepPullRequests: { access: "person", confirm: false },
  archiveOnClose: { access: "person", confirm: false },
  snoozeUntilLimit: { access: "agent", confirm: true },
  defaultPermissionMode: { access: "widenable", confirm: true },
  defaultProjectTrust: { access: "widenable", confirm: true },
  subagentDepth: { access: "widenable", confirm: true },
  subagentsRunning: { access: "widenable", confirm: true },
  subagentFailures: { access: "widenable", confirm: true },
  agentSettingsAccess: { access: "person", confirm: false },
  agentAnswerScope: { access: "person", confirm: false },
  windowsShell: { access: "person", confirm: false },
  agentBrowserAccess: { access: "person", confirm: false },
  allowPortForwardStreams: { access: "person", confirm: false },
  discoverSessionPorts: { access: "person", confirm: false },
  agentPreferences: { access: "person", confirm: false },
  onlyModels: { access: "person", confirm: false },
  agentDetails: { access: "person", confirm: false },
  quickReplies: { access: "person", confirm: false },
  usageSources: { access: "person", confirm: false },
  promptSuggestions: { access: "agent", confirm: true },
  keepAwake: { access: "agent", confirm: true },
  keepRecord: { access: "person", confirm: false },
  updateByItself: { access: "person", confirm: false },
  updateAgents: { access: "person", confirm: false },
  checkAgentUpdates: { access: "person", confirm: false },
};

export function settingChange(
  rule: { access?: unknown; confirm?: unknown } | undefined,
  widened: boolean,
) {
  if (rule?.access === "agent" && typeof rule.confirm === "boolean")
    return rule.confirm ? "confirm" : "direct";
  if (rule?.access === "widenable" && rule.confirm === true && widened) return "confirm";
  return undefined;
}

export class SettingsError extends MethodError {}

export type SettingsResult = { updated: Name[] };
export type SettingsCommit = (write: () => void, notices: string[]) => void;
export interface SettingsAgent {
  session: string;
  now(): number;
  check(): void;
  scrub: (text: string) => string;
  commit: SettingsCommit;
  confirm(
    details: Approval,
    stale: AbortSignal,
    apply: (commit: SettingsCommit) => SettingsResult,
  ): Promise<SettingsResult>;
}

export function checkSettingText(scrub: (text: string) => string, text: string) {
  if (scrub(text) !== text)
    throw new SettingsError(errorCode.notAllowed, "A setting contains private text");
}

const followedNames = Object.keys(followedSettings) as FollowedSetting[];

function sameStoredValue(left: unknown, right: unknown) {
  return JSON.stringify(left) === JSON.stringify(right);
}

function isAgentChoice(value: object): value is NewSessionAgent {
  return "thinkingLevel" in value && "fast" in value;
}

function checkStrings(scrub: (text: string) => string, value: SettingsValues[Name]) {
  if (typeof value === "string") checkSettingText(scrub, value);
  if (Array.isArray(value)) {
    for (const row of value) {
      if (row.agent !== null) checkSettingText(scrub, row.agent);
      checkSettingText(scrub, row.model);
    }
  } else if (typeof value === "object" && value !== null && isAgentChoice(value)) {
    for (const part of [value.agent, value.model, value.thinkingLevel])
      if (part !== null) checkSettingText(scrub, part);
  }
}

function preview(changes: unknown) {
  const input = previewJson(changes);
  if (Array.from(input).length > 32768)
    throw new SettingsError(
      errorCode.limitReached,
      "The preview is too large. Propose smaller changes.",
    );
  return {
    kind: "approval",
    title: "Change this connection's settings?",
    reason: null,
    subject: { kind: "tool", name: "settings_update", input },
    choices: [
      { id: "allow", label: "Allow once", allows: true },
      { id: "deny", label: "Deny", allows: false },
    ],
  } satisfies Approval;
}

export interface SettingsOptions {
  platform?: NodeJS.Platform | undefined;
  /** The settings that follow the person, which this server shares with their other computers. */
  saved: SavedSettings;
  adapters?: readonly Pick<AgentAdapter, "id" | "title">[];
  containsToken(text: string): boolean;
  /** `before` holds the values from before the change. */
  changed?: (params: Values, before: SettingsValues) => void;
  titleKeySet?: () => boolean;
  removeTitleKey?: () => void;
  db: DatabaseSync;
  directory: Directory;
  log: (line: string) => void;
}

function projectsFolder(path: string) {
  return path.startsWith("~\\") ? path.replaceAll("\\", "/") : path;
}

export class Settings {
  #options: SettingsOptions;
  #platform: NodeJS.Platform;
  #changes = new Map<string, number[]>();
  #pending = new Map<string, { names: Name[]; stale: AbortController }>();
  #shells?: WindowsShells;
  #values: SettingsValues = { ...defaultSettings };
  #onlyHere: ReadonlySet<FollowedSetting> = new Set();

  constructor(options: SettingsOptions) {
    this.#options = options;
    this.#platform = options.platform ?? nativePlatform;
  }

  get values(): SettingsValues {
    return this.#values;
  }

  /**
   * Invalid discovery and forwarding switches are off. Other invalid settings get their default.
   * A row of a name this server does not know is left alone.
   */
  load(): void {
    const { db, log } = this.#options;
    const rows = db
      .prepare(
        `SELECT name, CASE WHEN name IN ('priceOverrides','modelAliases','agentBrowserAccess','allowPortForwardStreams','discoverSessionPorts') AND octet_length(value) > ?
           THEN NULL ELSE value END AS value
         FROM settings WHERE name IN (${names.map(() => "?").join(", ")})`,
      )
      .all(maxSettingsBytes, ...names);
    const values: Record<string, unknown> = { ...defaultSettings };
    for (const row of rows) {
      const name = String(row.name) as keyof SettingsValues;
      const value = parse<unknown>(String(row.value), valueSchemas[name]);
      if (value === undefined && name === "allowPortForwardStreams") {
        values[name] = false;
        log("The stored allowPortForwardStreams value is invalid, so port forwarding is off");
      } else if (value === undefined && name === "agentBrowserAccess") {
        values[name] = false;
        log("The stored agentBrowserAccess value is invalid, so agent browser access is off");
      } else if (value === undefined && name === "discoverSessionPorts") {
        values[name] = false;
        log("The stored discoverSessionPorts value is invalid, so discovery is off");
      } else if (
        value === undefined ||
        ((name === "projectsFolder" || name === "worktreeFolder") &&
          typeof value === "string" &&
          hostPathError(value, this.#platform))
      ) {
        log(
          `The stored setting ${name} holds a value this server does not know, so it uses the default`,
        );
      } else {
        values[name] =
          name === "projectsFolder" && typeof value === "string" ? projectsFolder(value) : value;
      }
    }
    if (this.#platform === "win32") values.windowsShell ??= "auto";
    else delete values.windowsShell;
    this.#values = values as unknown as SettingsValues;
    this.#loadOnlyHere();
    for (const name of followedNames) {
      this.#options.saved.onTaken(name, () => this.#take([name]));
      if (this.#onlyHere.has(name)) continue;
      const common = this.#common(name);
      if (!sameStoredValue(this.#value(name), common))
        this.#values = { ...this.#values, [name]: common };
    }
    this.publish();
  }

  /** What this server has from before settings followed the person goes to them, once. */
  #loadOnlyHere() {
    const { db, saved } = this.#options;
    const named = (table: string) =>
      db
        .prepare(`SELECT name FROM ${table}`)
        .all()
        .map((row) => String(row.name))
        .filter(isFollowedSetting);
    const earlier = named("settings_to_share");
    if (earlier.length)
      inTransaction(db, () => {
        for (const name of earlier)
          if (!sameStoredValue(this.#values[name], defaultSettings[name]))
            saved.keepEarlier(name, partsOfSetting(name, this.#values[name]));
        db.exec("DELETE FROM settings_to_share");
      });
    this.#onlyHere = new Set(named("settings_only_here"));
  }

  #storeOnlyHere(names: ReadonlySet<FollowedSetting>) {
    const { db } = this.#options;
    db.exec("DELETE FROM settings_only_here");
    const insert = db.prepare("INSERT INTO settings_only_here (name) VALUES (?)");
    for (const name of names) insert.run(name);
  }

  /**
   * The value for every computer. When this server cannot use it, it is the default, or for a list
   * what the server has.
   */
  #common(name: FollowedSetting): SettingsValues[FollowedSetting] {
    const parts = new Map(
      [...this.#options.saved.parts(name)].filter(([part, value]) => part === "" || value !== null),
    );
    const value = settingOfParts(name, parts, this.#values[name]);
    const parsed = valueSchemas[name].safeParse(value);
    return parsed.success && !this.#options.containsToken(JSON.stringify(parsed.data))
      ? (parsed.data as SettingsValues[FollowedSetting])
      : partsOfSetting(name, defaultSettings[name]).has("")
        ? defaultSettings[name]
        : this.#values[name];
  }

  /** Uses the common values of settings, apart from those with a value for this computer only. */
  #take(names: readonly FollowedSetting[]) {
    const values = Object.fromEntries(
      names
        .filter((name) => !this.#onlyHere.has(name))
        .map((name) => [name, this.#common(name)] as const)
        .filter(([name, value]) => !sameStoredValue(this.#value(name), value)),
    ) as Values;
    const given = Object.keys(values) as FollowedSetting[];
    if (given.length)
      this.#write("other computer", values, given, (write) =>
        inTransaction(this.#options.db, write),
      );
  }

  /** Goes back to the common value of settings that have one for this computer only. */
  follow(names: readonly string[]) {
    const back = names.filter(isFollowedSetting).filter((name) => this.#onlyHere.has(name));
    if (!back.length) return;
    const onlyHere = new Set([...this.#onlyHere].filter((name) => !back.includes(name)));
    inTransaction(this.#options.db, () => this.#storeOnlyHere(onlyHere));
    this.#onlyHere = onlyHere;
    this.#take(back);
    this.publish();
  }

  #access(name: Name) {
    return settingChange(settingAccess[name], this.#values.agentSettingsAccess === "widened");
  }

  #value(name: Name) {
    if (name === "priceOverrides" || name === "modelAliases") return this.#values[name] ?? [];
    if (name === "displayName" || name === "displayIcon") return this.#values[name] ?? "";
    return this.#values[name];
  }

  #checkValue(value: SettingsValues[Name], scrub?: (text: string) => string) {
    const encoded = JSON.stringify(value);
    if (this.#options.containsToken(encoded))
      throw new SettingsError(errorCode.notAllowed, "A setting contains private text");
    if (scrub) {
      checkStrings(scrub, value);
      checkSettingText(scrub, encoded);
    }
  }

  read(scrub: (text: string) => string, selection?: string[]) {
    if (selection?.some((name) => !Object.hasOwn(valueSchemas, name)))
      throw new SettingsError(errorCode.invalidParams, "Unknown setting");
    return names
      .slice()
      .sort()
      .flatMap((name) => {
        if (selection && !selection.includes(name)) return [];
        const change = this.#access(name);
        if (!change) {
          if (!selection) return [];
          throw new SettingsError(errorCode.notAllowed, "This setting is private");
        }
        const value = this.#value(name);
        this.#checkValue(value, scrub);
        return [{ name, value, change }];
      });
  }

  update(caller: "person", params: Update): void;
  update(caller: SettingsAgent, params: Update): SettingsResult | Promise<SettingsResult>;
  update(caller: "person" | SettingsAgent, { scope, ...params }: Update) {
    if (caller !== "person") caller.check();
    const parsed = settingsUpdateParamsSchema.safeParse(params);
    if (!parsed.success) throw new SettingsError(errorCode.invalidParams, "Invalid settings");
    if (parsed.data.projectsFolder)
      parsed.data.projectsFolder = projectsFolder(parsed.data.projectsFolder);
    for (const path of [parsed.data.worktreeFolder, parsed.data.projectsFolder]) {
      if (!path) continue;
      const error = hostPathError(path, this.#platform);
      if (error) throw new SettingsError(errorCode.invalidParams, error);
    }
    const choice = parsed.data.windowsShell;
    if (choice !== undefined) {
      if (this.#platform !== "win32" || caller !== "person")
        throw new SettingsError(errorCode.notAllowed, "This shell setting is unavailable.");
      if (choice !== "auto" && !this.#shells?.[choice])
        throw new SettingsError(
          errorCode.invalidParams,
          "This shell is not installed. Check again.",
        );
    }
    const next = parsed.data.titleApi;
    const old = this.#values.titleApi;
    if (
      caller === "person" &&
      next !== undefined &&
      (!next || (old && (next.kind !== old.kind || next.address !== old.address)))
    ) {
      if (this.#values.titleWriter === "api" && parsed.data.titleWriter === undefined)
        parsed.data.titleWriter = null;
      for (const field of ["gitTextWriter", "dictationWriter"] as const) {
        const value = this.#values[field];
        if (value && "api" in value && parsed.data[field] === undefined) parsed.data[field] = null;
      }
    }
    for (const writer of [
      parsed.data.titleWriter,
      parsed.data.gitTextWriter,
      parsed.data.dictationWriter,
    ]) {
      if (!writer || writer === "api") continue;
      if ("api" in writer) {
        if (!(next === undefined ? old : next))
          throw new SettingsError(errorCode.invalidParams, "Set a model API connection first.");
        continue;
      }
      const adapter = this.#options.adapters?.find(({ id }) => id === writer.agent);
      if (!adapter) throw new SettingsError(errorCode.invalidParams, "Unknown title writer agent.");
      if (!adapter.title)
        throw new SettingsError(errorCode.invalidParams, "This agent cannot write titles.");
    }
    const given = names.filter((name) => parsed.data[name] !== undefined);
    if (caller === "person") {
      const values = { ...parsed.data, ...withChangedSettings(this.#values, parsed.data) };
      if (!settingsUpdateParamsSchema.safeParse(values).success)
        throw new SettingsError(errorCode.invalidParams, "This is more than the server keeps");
      for (const name of given) this.#checkValue(values[name]);
      this.#write(caller, values, given, (write) => inTransaction(this.#options.db, write), scope);
      return;
    }
    if (given.length > 8) throw new SettingsError(errorCode.invalidParams, "Too many settings");
    const batch = structuredClone(parsed.data);
    const changes = this.#prepare(caller, batch, given);
    const updated = changes.map(({ name }) => name);
    if (!changes.length) return { updated };
    if (!changes.some(({ change }) => change === "confirm")) {
      this.#write(caller, batch, updated, caller.commit);
      return { updated };
    }
    if (this.#pending.has(caller.session))
      throw new SettingsError("busy", "A settings proposal is already open");
    const details = preview(changes.map(({ name, old, value }) => ({ name, old, new: value })));
    const checkPreview = () => {
      checkSettingText(caller.scrub, details.subject.input);
      checkSettingText(caller.scrub, JSON.stringify(details));
    };
    checkPreview();
    const stale = new AbortController();
    this.#pending.set(caller.session, { names: given, stale });
    const clear = () => {
      if (this.#pending.get(caller.session)?.stale === stale) this.#pending.delete(caller.session);
    };
    try {
      return caller
        .confirm(details, stale.signal, (commit) => {
          caller.check();
          if (this.#pending.get(caller.session)?.stale !== stale || stale.signal.aborted)
            throw new SettingsError("busy", "The settings proposal expired");
          clear();
          const current = this.#prepare(caller, batch, given);
          if (!sameStoredValue(changes, current))
            throw new SettingsError("busy", "The settings proposal changed");
          checkPreview();
          this.#write(caller, batch, updated, commit);
          return { updated };
        })
        .finally(clear);
    } catch (error) {
      clear();
      throw error;
    }
  }

  #prepare(caller: SettingsAgent, params: Values, given: Name[]) {
    const changes = given.flatMap((name) => {
      const change = this.#access(name);
      if (!change) throw new SettingsError(errorCode.notAllowed, "This setting is private");
      const old = this.#value(name);
      const value = params[name];
      this.#checkValue(old, caller.scrub);
      this.#checkValue(value, caller.scrub);
      return sameStoredValue(old, value) ? [] : [{ name, old, value, change }];
    });
    const updated = changes.map(({ name }) => name);
    checkSettingText(caller.scrub, JSON.stringify({ updated }));
    for (const name of updated) checkSettingText(caller.scrub, notice(name));
    const recent = this.#recent(caller.session, caller.now());
    if (recent.length + updated.length > 10)
      throw new SettingsError(
        errorCode.limitReached,
        "A session can change only 10 settings per hour",
      );
    return changes;
  }

  #recent(session: string, now: number) {
    return (this.#changes.get(session) ?? []).filter((at) => at > now - hour);
  }

  #write(
    caller: "person" | "other computer" | SettingsAgent,
    values: Values,
    selected: Name[],
    commit: SettingsCommit,
    scope?: Update["scope"],
  ) {
    const given = selected.map((name) => [name, values[name]] as const);
    const changed = selected.filter((name) => !sameStoredValue(this.#value(name), values[name]));
    const params: Values = Object.fromEntries(given);
    const isAgent = typeof caller === "object";
    const followed = caller === "other computer" ? [] : selected.filter(isFollowedSetting);
    const isForHere = (name: FollowedSetting) =>
      isAgent || scope === "here" || (scope === undefined && this.#onlyHere.has(name));
    const onlyHere = new Set(this.#onlyHere);
    for (const name of followed) {
      if (isForHere(name)) onlyHere.add(name);
      else onlyHere.delete(name);
    }
    let shared: SavedSetting[] = [];
    const write = () => {
      if (params.continueAfterLimit === false)
        this.#options.db.exec(
          `UPDATE sessions SET continue_at = NULL
          WHERE continue_at IS NOT NULL AND id NOT IN (
            SELECT s.session FROM mission_sessions s JOIN missions m ON m.id = s.mission
            WHERE coalesce(json_extract(m.definition, '$.continueAfterLimit'), 1))`,
        );
      const upsert = this.#options.db.prepare(
        "INSERT INTO settings (name, value) VALUES (?, ?) ON CONFLICT (name) DO UPDATE SET value = excluded.value",
      );
      for (const [name, value] of given) upsert.run(name, JSON.stringify(value));
      const next = params.titleApi;
      const old = this.#values.titleApi;
      if (next !== undefined && (!next || next.kind !== old?.kind || next.address !== old.address))
        this.#options.removeTitleKey?.();
      if (followed.length) this.#storeOnlyHere(onlyHere);
      shared = followed
        .filter((name) => !isForHere(name))
        .flatMap((name) => this.#options.saved.change(name, this.#newParts(name, params[name])));
    };
    commit(write, isAgent ? selected.map(notice) : []);
    this.#onlyHere = onlyHere;
    this.#options.saved.tell(shared);
    if (isAgent) {
      const now = caller.now();
      for (const [session, times] of this.#changes)
        if (times[times.length - 1]! <= now - hour) this.#changes.delete(session);
      const recent = this.#recent(caller.session, now);
      this.#changes.set(caller.session, [...recent, ...selected.map(() => now)]);
    }
    const before = this.#values;
    this.#values = { ...before, ...params };
    for (const proposal of this.#pending.values()) {
      if (
        changed.includes("agentSettingsAccess") ||
        changed.some((name) => proposal.names.includes(name))
      )
        proposal.stale.abort();
    }
    this.#options.changed?.(params, before);
    this.publish();
    for (const [name, value] of given) {
      if (caller !== "person" || unloggedValues.has(name) || typeof value !== "string")
        this.#options.log(`Set the setting ${name}`);
      else this.#options.log(`Set the setting ${name} to ${value}`);
    }
  }

  /** The parts of a new common value that differ from the one there is, null for one removed. */
  #newParts(name: FollowedSetting, value: SettingsValues[FollowedSetting]) {
    const before = partsOfSetting(name, this.#common(name));
    const parts = partsOfSetting(name, value);
    return new Map([
      ...[...before.keys()].filter((part) => !parts.has(part)).map((part) => [part, null] as const),
      ...[...parts].filter(([part, next]) => !sameStoredValue(before.get(part), next)),
    ]);
  }

  shellsChecked(shells: WindowsShells) {
    if (sameStoredValue(this.#shells, shells)) return;
    this.#shells = shells;
    this.publish();
  }

  publish(): void {
    const choice = this.#values.windowsShell;
    if (this.#shells && choice)
      this.#shells = { ...this.#shells, effective: effectiveShell(choice, this.#shells) };

    const data = {
      ...this.#values,
      ...(this.#shells && { windowsShells: { ...this.#shells } }),
      onlyHere: [...this.#onlyHere].sort(),
      ...(this.#values.titleApi && { titleKeySet: this.#options.titleKeySet?.() }),
    };
    this.#options.directory.put({ kind: "settings", id: settingsEntityId, data });
  }
}

function parse<T>(text: string, schema: ValueSchema<T>): T | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const parsed = schema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}

function notice(name: Name) {
  return `Changed the setting ${name}.`;
}
