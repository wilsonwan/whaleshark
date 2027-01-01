import {
  maxSavedSettingValueBytes,
  savedSettings,
  savedSettingsFeature,
  serverIdSchema,
  sessionPinOrderFeature,
} from "@whaleshark/protocol";
import type { SourceState } from "./data";
import { sessionOrder, type Session, type SortBy } from "./model";
import { ownSessions } from "./owner";
import { hasFeature, ready } from "./ready";

export const pinSetting = "sidebar.sessionPinOrder";

export function sessionPins(state: SourceState | undefined, saved: readonly string[]) {
  const servers = new Map<string, string>();
  for (const { id, connection, serverId } of state?.machines ?? []) {
    if (
      serverId &&
      serverIdSchema.safeParse(serverId).success &&
      ready(connection) &&
      hasFeature(connection, sessionPinOrderFeature) &&
      hasFeature(connection, savedSettingsFeature)
    )
      servers.set(id, serverId);
  }
  function identity(row: Session) {
    const server = servers.get(row.machine);
    if (!server) return;
    const prefix = row.machine + "/";
    const original = row.id.startsWith(prefix) ? row.id.slice(prefix.length) : row.id;
    return server + "/" + original;
  }
  function key(row: Session) {
    const id = identity(row);
    if (!id || row.pinnedAt === null) return;
    const slash = id.indexOf("/");
    return id.slice(0, slash) + "/" + row.pinnedAt + id.slice(slash);
  }
  const ranks = new Map(saved.map((id, index) => [id, index]));
  function compare(sort: SortBy) {
    const ordinary = sessionOrder(sort);
    return (a: Session, b: Session) => {
      if (a.pinnedAt === null || b.pinnedAt === null) return ordinary(a, b);
      const left = key(a);
      const right = key(b);
      const rank = (ranks.get(left ?? "") ?? -1) - (ranks.get(right ?? "") ?? -1);
      if (rank) return rank;
      if (a.pinnedAt !== b.pinnedAt) return b.pinnedAt - a.pinnedAt;
      const first = left ?? a.id;
      const second = right ?? b.id;
      return first < second ? -1 : first > second ? 1 : 0;
    };
  }
  function move(
    from: Session,
    visible: readonly Session[],
    target: Session | undefined,
    after: boolean,
    restore: readonly Session[] = [],
  ) {
    const sourceKey = key(from);
    const anchor = target && key(target);
    if (!sourceKey || (target && !anchor) || sourceKey === anchor) return;
    const all = new Map<string, string>();
    const rows = [
      ...ownSessions(state?.sessions).filter((row) => row.id !== from.id && !row.parent),
      from,
    ];
    for (const row of rows.filter((row) => row.pinnedAt !== null).sort(compare("active"))) {
      const position = key(row);
      if (position) all.set(identity(row)!, position);
    }
    const sequence = [...all.values()].filter((position) => !ranks.has(position));
    for (const position of saved) {
      const first = position.indexOf("/");
      const second = position.indexOf("/", first + 1);
      const id = position.slice(0, first) + position.slice(second);
      if (!all.has(id) || all.get(id) === position) sequence.push(position);
    }
    const shown = new Set(visible.map(key));
    const before = saved.length
      ? sequence.filter((position) => shown.has(position))
      : [...shown].filter((position) => position !== undefined);
    const next = before.filter((position) => position !== sourceKey);
    if (anchor && !next.includes(anchor)) return;
    next.splice(anchor ? next.indexOf(anchor) + Number(after) : 0, 0, sourceKey);
    if (next.length === before.length && next.every((v, i) => before[i] === v)) return;
    shown.add(sourceKey);
    let index = 0;
    const result = sequence.map((position) => (shown.has(position) ? next[index++]! : position));
    if (fitsPinOrder(result)) return result;
    const connected = new Set(servers.values());
    const keep = new Set([...all.values(), ...restore.map(key)]);
    return result.filter(
      (position) => keep.has(position) || !connected.has(position.slice(0, position.indexOf("/"))),
    );
  }
  return { compare, identity, move, saved, ordered: servers.size > 0 && saved.length > 0 };
}

export function fitsPinOrder(keys: readonly string[]) {
  return (
    !!savedSettings[pinSetting].read(keys) &&
    new TextEncoder().encode(JSON.stringify(keys)).length <= maxSavedSettingValueBytes
  );
}
