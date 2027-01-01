import {
  agentPreferenceSchema,
  priceEntryName,
  type AgentPreference,
  type AgentPreferences,
  type ChangedEntries,
  type ParsedParams,
  type SettingsValues,
} from "@whaleshark/protocol";

/**
 * The list as it is now, with only the entries named in `changed` taken from the list an app sent.
 * A named entry that the app did not send is removed. A new one comes after the entry it followed
 * in the app's list.
 */
export function withChangedEntries<T>(
  now: readonly T[],
  sent: readonly T[],
  changed: readonly string[],
  nameOf: (entry: T) => string,
): T[] {
  const names = new Set(changed);
  const given = new Map(sent.map((entry) => [nameOf(entry), entry]));
  const entries = now.flatMap((entry) => {
    const name = nameOf(entry);
    if (!names.has(name)) return [entry];
    const next = given.get(name);
    return next === undefined ? [] : [next];
  });
  const placeOf = (entry: T) => entries.findIndex((other) => nameOf(other) === nameOf(entry));
  sent.forEach((entry, index) => {
    if (!names.has(nameOf(entry)) || placeOf(entry) >= 0) return;
    const before = sent.slice(0, index).findLast((earlier) => placeOf(earlier) >= 0);
    entries.splice(before === undefined ? 0 : placeOf(before) + 1, 0, entry);
  });
  return entries;
}

type Entries<T> = Readonly<Record<string, T>>;

const own = <T>(entries: Entries<T>, name: string): T | undefined =>
  Object.hasOwn(entries, name) ? entries[name] : undefined;

function withChangedMap<T>(now: Entries<T>, sent: Entries<T>, changed: readonly string[]) {
  const lists = withChangedEntries(
    Object.entries(now),
    Object.entries(sent),
    changed,
    ([agent]) => agent,
  );
  return Object.fromEntries(lists);
}

function withChangedPreferences(
  now: AgentPreferences,
  sent: AgentPreferences,
  changed: readonly string[],
): AgentPreferences {
  const agents = new Map(Object.entries(now));
  const variables = new Map<string, string[]>();
  for (const name of changed) {
    const [agent = "", field = "", ...variable] = name.split("/");
    if (field === "env") {
      variables.set(agent, [...(variables.get(agent) ?? []), variable.join("/")]);
    } else if (Object.hasOwn(agentPreferenceSchema.shape, field)) {
      const { [field as keyof AgentPreference]: _, ...others } = agents.get(agent) ?? {};
      const value = own(sent, agent)?.[field as keyof AgentPreference];
      agents.set(agent, value === undefined ? others : { ...others, [field]: value });
    }
  }
  for (const [agent, names] of variables) {
    const { env: before = [], ...others } = agents.get(agent) ?? {};
    const env = withChangedEntries(before, own(sent, agent)?.env ?? [], names, ({ name }) => name);
    agents.set(agent, env.length > 0 ? { ...others, env } : others);
  }
  return Object.fromEntries([...agents].filter(([, preference]) => Object.keys(preference).length));
}

type Lists = Partial<Pick<SettingsValues, keyof ChangedEntries>>;

/** The lists of an update as they become, with only the entries it names taken from it. */
export function withChangedSettings(
  now: Lists,
  { changed = {}, ...sent }: ParsedParams<"settings.update">,
): Lists {
  const lists: Lists = {};
  if (changed.priceOverrides && sent.priceOverrides)
    lists.priceOverrides = withChangedEntries(
      now.priceOverrides ?? [],
      sent.priceOverrides,
      changed.priceOverrides,
      (row) => priceEntryName(row),
    );
  if (changed.modelAliases && sent.modelAliases)
    lists.modelAliases = withChangedEntries(
      now.modelAliases ?? [],
      sent.modelAliases,
      changed.modelAliases,
      (row) => priceEntryName(row),
    );
  if (changed.onlyModels && sent.onlyModels)
    lists.onlyModels = withChangedMap(now.onlyModels ?? {}, sent.onlyModels, changed.onlyModels);
  if (changed.agentDetails && sent.agentDetails)
    lists.agentDetails = withChangedMap(
      now.agentDetails ?? {},
      sent.agentDetails,
      changed.agentDetails,
    );
  if (changed.quickReplies && sent.quickReplies)
    lists.quickReplies = withChangedMap(
      now.quickReplies ?? {},
      sent.quickReplies,
      changed.quickReplies,
    );
  if (changed.usageSources && sent.usageSources)
    lists.usageSources = withChangedMap(
      now.usageSources ?? {},
      sent.usageSources,
      changed.usageSources,
    );
  if (changed.agentPreferences && sent.agentPreferences)
    lists.agentPreferences = withChangedPreferences(
      now.agentPreferences ?? {},
      sent.agentPreferences,
      changed.agentPreferences,
    );
  return lists;
}
