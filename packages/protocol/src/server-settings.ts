import { z } from "zod";
import {
  agentLookSchema,
  maxDetailedAgents,
  type AgentDetail,
  type AgentDetails,
} from "./agent-details.ts";
import { agentIdSchema } from "./agent-identity.ts";
import {
  agentPreferenceSchema,
  addedModelSchema,
  maxAddedModels,
  maxOnlyModels,
  maxPriceOverrides,
  modelIdSchema,
  priceRowSchema,
  modelAliasSchema,
  type ModelAlias,
  type AgentPreference,
  type AgentPreferences,
  type OnlyModels,
  type PriceRow,
} from "./directory.ts";
import { type SettingsValues } from "./settings.ts";

const prefix = "server.";

/**
 * What a server keeps for one of its settings among those that follow the person: one entry with
 * an empty key, or one for each entry of a list, so that lists merge entry by entry.
 */
export type SettingParts = ReadonlyMap<string, unknown>;

interface Followed<Value> {
  parts(value: Value): SettingParts;
  /**
   * The value the parts make, unchecked and undefined for none, with the entries of a list in the
   * order they have in `now`. An entry this version does not know is left out.
   */
  value(parts: SettingParts, now: Value): unknown;
}

const whole = {
  parts: (value: unknown): SettingParts => new Map([["", value]]),
  value: (parts: SettingParts): unknown => parts.get(""),
};

/** The entries that parse, those that `now` has first and in its order, then the others by key. */
function inOrder<T>(
  parts: Iterable<[string, unknown]>,
  now: Iterable<string>,
  schema: { safeParse(value: unknown): { success: true; data: T } | { success: false } },
): [string, T][] {
  const places = new Map([...now].map((key, index) => [key, index]));
  const place = (key: string) => places.get(key) ?? places.size;
  return [...parts]
    .flatMap(([key, value]): [string, T][] => {
      const parsed = schema.safeParse(value);
      return parsed.success ? [[key, parsed.data]] : [];
    })
    .sort(([a], [b]) => place(a) - place(b) || (a < b ? -1 : 1));
}

const ofAgents = (parts: Iterable<[string, unknown]>) =>
  [...parts].filter(([key]) => agentIdSchema.safeParse(key.split("/", 1)[0]).success);

/** What names a price among the others: no two prices of a list have the same. */
export const priceEntryName = ({ agent, model }: Pick<PriceRow, "model" | "agent">) =>
  `${agent ?? ""}/${model.toLowerCase()}`;

const prices: Followed<PriceRow[] | undefined> = {
  parts: (rows = []) => new Map(rows.map((row) => [priceEntryName(row), row])),
  value: (parts, now = []) => {
    return inOrder(parts, now.map(priceEntryName), priceRowSchema)
      .flatMap(([key, row]) => (priceEntryName(row) === key ? [row] : []))
      .slice(0, maxPriceOverrides);
  },
};

const onlyModels: Followed<OnlyModels | undefined> = {
  parts: (lists = {}) => new Map(Object.entries(lists)),
  value: (parts, now = {}) =>
    Object.fromEntries(
      inOrder(ofAgents(parts), Object.keys(now), z.array(modelIdSchema).max(maxOnlyModels)),
    ),
};

/** How an agent is called and drawn. That it was removed stays with its computer. */
const agentDetails: Followed<AgentDetails | undefined> = {
  parts: (agents = {}) =>
    new Map(
      Object.entries(agents).flatMap(([agent, { name, colour }]): [string, unknown][] =>
        name || colour ? [[agent, { ...(name && { name }), ...(colour && { colour }) }]] : [],
      ),
    ),
  value: (parts, now = {}) => {
    const known = [...parts].filter(([key]) => agentIdSchema.safeParse(key).success);
    const looks = new Map(inOrder(known, [], agentLookSchema));
    const agents = [...new Set([...Object.keys(now), ...looks.keys()])]
      .map((agent): [string, AgentDetail] => [
        agent,
        { ...looks.get(agent), ...(now[agent]?.removed && { removed: true }) },
      ])
      .filter(([, own]) => Object.keys(own).length > 0);
    return Object.fromEntries(agents.slice(0, maxDetailedAgents));
  },
};

const pickerSchema = agentPreferenceSchema.pick({ hidden: true, order: true });
const addedSchema = addedModelSchema.omit({ id: true });

/** Only which models an agent shows. What else is set up for an agent stays with its computer. */
const agentPreferences: Followed<AgentPreferences | undefined> = {
  parts: (agents = {}) =>
    new Map(
      Object.entries(agents).flatMap(([agent, { hidden, order, added }]): [string, unknown][] => [
        ...(hidden?.length || order?.length
          ? [
              [agent, { ...(hidden?.length && { hidden }), ...(order?.length && { order }) }] as [
                string,
                unknown,
              ],
            ]
          : []),
        ...(added ?? []).map(({ id, ...model }): [string, unknown] => [`${agent}/${id}`, model]),
      ]),
    ),
  value: (parts, now = {}) => {
    const agents = new Map<string, AgentPreference>();
    for (const [agent, preference] of Object.entries(now)) {
      const { hidden: _hidden, order: _order, added: _added, ...own } = preference;
      agents.set(agent, own);
    }
    const entries = ofAgents(parts);
    const pickers = entries.filter(([key]) => !key.includes("/"));
    for (const [agent, picker] of inOrder(pickers, [], pickerSchema))
      agents.set(agent, { ...agents.get(agent), ...picker });
    const before = Object.entries(now).flatMap(([agent, { added = [] }]) =>
      added.map(({ id }) => `${agent}/${id}`),
    );
    const models = entries.filter(([key]) => key.includes("/"));
    for (const [key, model] of inOrder(models, before, addedSchema)) {
      const slash = key.indexOf("/");
      const agent = key.slice(0, slash);
      const added = agents.get(agent)?.added ?? [];
      if (added.length < maxAddedModels)
        agents.set(agent, {
          ...agents.get(agent),
          added: [...added, { id: key.slice(slash + 1), ...model }],
        });
    }
    return Object.fromEntries([...agents].filter(([, own]) => Object.keys(own).length > 0));
  },
};

/**
 * The settings of a server that follow the person to every computer. Any other stays with its
 * computer: its name, folders and keys, and everything that decides what an agent may do.
 */
export const followedSettings = {
  newSessionAgent: whole,
  branchPrefix: whole,
  branchNaming: whole,
  branchInstructions: whole,
  titleInstructions: whole,
  gitTextStyle: whole,
  gitTextRules: whole,
  pullRequestTemplate: whole,
  dropAgentCredit: whole,
  promptSuggestions: whole,
  continueAfterLimit: whole,
  snoozeUntilLimit: whole,
  worktreeSweep: whole,
  worktreeIdleDays: whole,
  updateByItself: whole,
  priceOverrides: prices,
  modelAliases: {
    parts: (rows = []) => new Map(rows.map((row) => [priceEntryName(row), row])),
    value: (parts, now = []) =>
      inOrder(parts, now.map(priceEntryName), modelAliasSchema).flatMap(([key, row]) =>
        priceEntryName(row) === key ? [row] : [],
      ),
  } satisfies Followed<ModelAlias[] | undefined>,
  onlyModels,
  agentPreferences,
  agentDetails,
} satisfies { [Name in keyof SettingsValues]?: Followed<SettingsValues[Name]> };

export type FollowedSetting = keyof typeof followedSettings;

export const isFollowedSetting = (name: string): name is FollowedSetting =>
  Object.hasOwn(followedSettings, name);

/** The parts of a setting's value. */
export const partsOfSetting = <Name extends FollowedSetting>(
  name: Name,
  value: SettingsValues[Name],
): SettingParts => (followedSettings[name] as Followed<SettingsValues[Name]>).parts(value);

/** The value that parts make, as `Followed` says. Check it before use. */
export const settingOfParts = <Name extends FollowedSetting>(
  name: Name,
  parts: SettingParts,
  now: SettingsValues[Name],
): unknown => (followedSettings[name] as Followed<SettingsValues[Name]>).value(parts, now);

/** Lists of a server that follow the person and are not among its settings. */
export const followedLists = {
  favorites: "favorites",
  words: "words",
  /** The name of each project, by its `sharedKey`. */
  projectNames: "projectNames",
  /** Whether its new sessions start in a worktree, by the same key. */
  projectWorktrees: "projectWorktrees",
  /** The agent and model of its new sessions, or false to follow the computer, by the same key. */
  projectAgents: "projectAgents",
  /** Its icon, or false for the one a server finds, by the same key. */
  projectIcons: "projectIcons",
  /** How its commits and pull requests are written, or false for nothing chosen, by the same key. */
  projectGitText: "projectGitText",
  /** Session title instructions, or false to follow the computer, by the same key. */
  projectTitleText: "projectTitleText",
  /** True for each `sharedKey` whose projects are different ones. */
  projectsApart: "projectsApart",
} as const;

/** What a server's copy calls a part of one of its settings or lists. */
export const serverSettingName = (setting: string, part = "") =>
  prefix + setting + (part && `/${part}`);

/** The setting or list of a server and the part a name is of, or undefined for any other name. */
export function splitServerSettingName(
  name: string,
): { setting: string; part: string } | undefined {
  if (!name.startsWith(prefix)) return undefined;
  const slash = name.indexOf("/");
  return slash < 0
    ? { setting: name.slice(prefix.length), part: "" }
    : { setting: name.slice(prefix.length, slash), part: name.slice(slash + 1) };
}
