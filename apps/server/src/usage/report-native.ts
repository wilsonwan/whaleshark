import { hash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { NativeUsage } from "./native-log.ts";
import { addNative, nativeBlocks, type Source } from "./native-blocks.ts";
import { type Question, Share } from "./report-sums.ts";

type Rows = NativeUsage[];

function lowerBound(rows: Rows, at: number) {
  let low = 0,
    high = rows.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (rows[middle]!.at < at) low = middle + 1;
    else high = middle;
  }
  return low;
}

function managed(db: DatabaseSync) {
  const rows =
    db.prepare(`SELECT agent,agent_reference,coalesce(cli_usage.created,0) AS created FROM (
    SELECT s.agent,s.agent_reference FROM sessions s WHERE s.agent_reference IS NOT NULL
      AND EXISTS (SELECT 1 FROM usage u WHERE u.session_id=s.id AND u.agent=s.agent)
    UNION ALL SELECT s.agent,s.agent_reference FROM sessions s JOIN cli_usage USING(agent,agent_reference)
    UNION ALL SELECT agent,agent_reference FROM removed_sessions WHERE agent_reference IS NOT NULL
    UNION ALL SELECT agent,agent_reference FROM side_chat_copies) refs LEFT JOIN cli_usage USING(agent,agent_reference)`);
  const owned = new Map<string, number>();
  for (const row of rows.iterate())
    owned.set(row.agent + ":" + row.agent_reference, Number(row.created));
  return owned;
}

function external(value: string) {
  return "native-" + hash("sha256", value).slice(0, 24);
}

function* inRange({ rows, slots }: Source, since: number, until: number, buckets?: number[]) {
  let i = 0,
    bucket = 0;
  for (const slot of slots.values()) {
    if (slot.first >= until) break;
    if (slot.last >= since) {
      while (buckets && bucket + 1 < buckets.length && slot.first >= buckets[bucket + 1]!) bucket++;
      if (slot.first >= since && slot.last < (buckets?.[bucket + 1] ?? until)) {
        yield* slot.shares;
      } else {
        for (let j = i; j < i + slot.length; j++) {
          const row = rows[j]!;
          if (row.at >= since && row.at < until) yield row;
        }
      }
    }
    i += slot.length;
  }
}

function* chronological(parts: ReturnType<typeof inRange>[]) {
  if (parts.length === 1) {
    yield* parts[0]!;
    return;
  }
  const heads = parts.map((part) => part.next().value);
  for (;;) {
    let next = -1,
      at = Infinity;
    for (let i = 0; i < heads.length; i++) {
      const item = heads[i];
      if (item && item.at < at) {
        next = i;
        at = item.at;
      }
    }
    if (next < 0) return;
    yield heads[next]!;
    heads[next] = parts[next]!.next().value;
  }
}

export async function readNative(
  db: DatabaseSync,
  rows: Rows,
  question: Question,
  buckets: number[] | undefined,
  include: (part: Share, session: string, project: string, folder?: string) => void,
  step: number,
  pause: () => Promise<void>,
) {
  const { agent, since, until, by, project } = question;
  const owned = managed(db);
  const projects = new Map<string, string>();
  for (const row of db.prepare("SELECT id,path FROM projects WHERE removed_at IS NULL").iterate())
    projects.set(String(row.path), String(row.id));
  const shutdowns = new Map<string, number>();
  const ids = new Map<string, string>();
  function id(value: string) {
    let key = ids.get(value);
    if (key === undefined) {
      key = external(value);
      ids.set(value, key);
    }
    return key;
  }
  function eligible(part: Share) {
    if (agent && agent !== part.agent) return;
    if (part.agent === "copilot" && shutdowns.get(part.session + ":" + part.model) !== part.at)
      return;
    const reference = part.agent + ":" + part.session;
    if (part.at >= (owned.get(reference) ?? Infinity)) return;
    const known = projects.get(part.project);
    if (project && known && project !== known) return;
    include(
      part,
      (part.externalSession ??= id(reference)),
      known ?? (part.externalProject ??= id("project:" + part.project)),
      by === "session" || !known ? part.project : undefined,
    );
  }

  let visited = 0;
  const groups = await nativeBlocks(rows, agent, owned, step, pause);
  if (!groups) return direct();
  for (const { slots } of groups) {
    for (const slot of slots.values()) {
      for (const part of slot.shares) {
        if (
          part.agent !== "copilot" ||
          part.at >= (owned.get("copilot:" + part.session) ?? Infinity)
        )
          continue;
        const key = part.session + ":" + part.model;
        if ((shutdowns.get(key) ?? -Infinity) < part.at) shutdowns.set(key, part.at);
      }
    }
  }
  const parts = groups.map((group) => inRange(group, since, until, buckets));
  for (const item of chronological(parts)) {
    if (item instanceof Share) eligible(item);
    else single(item);
    if (++visited >= step) {
      await pause();
      visited = 0;
    }
  }

  function single(row: NativeUsage) {
    const part = new Share(row.at, row.agent, row.model, row.session, row.cwd);
    addNative(part, row);
    eligible(part);
  }

  async function direct() {
    for (const row of rows) {
      if (row.agent === "copilot" && row.at < (owned.get("copilot:" + row.session) ?? Infinity))
        shutdowns.set(row.session + ":" + row.model, row.at);
      if (++visited >= step) {
        await pause();
        visited = 0;
      }
    }
    for (let i = lowerBound(rows, since); i < rows.length && rows[i]!.at < until; i++) {
      single(rows[i]!);
      if (++visited >= step) {
        await pause();
        visited = 0;
      }
    }
  }
}
