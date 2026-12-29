import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import { errorCode, type PriceRow, type Result } from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import { exact } from "./figures.ts";
import type { UsageHistory } from "./history.ts";
import type { NativeUsage } from "./native-log.ts";
import { prices, pricesAsOf } from "./prices.ts";
import { readNative } from "./report-native.ts";
import { StoredUsage } from "./report-server.ts";
import { type Question, type Share, Sums } from "./report-sums.ts";

type Report = Result<"usage.report">;

interface Group {
  key: string;
  agent: string;
  model: string | null;
  sums: Sums;
  folder?: string;
}

function name(folder: string) {
  return (
    basename(folder)
      .replace(/\p{Cc}/gu, "")
      .trim()
      .slice(0, 90) || "Other"
  );
}

function page(
  db: DatabaseSync,
  by: Question["by"],
  groups: Group[],
  price: ReturnType<typeof prices>,
): Report["rows"] {
  const project = db.prepare("SELECT name, removed_at FROM projects WHERE id = ?");
  const session = db.prepare(
    "SELECT title FROM sessions WHERE id = ?1 UNION ALL SELECT title FROM removed_sessions WHERE id = ?1",
  );
  return groups.map(({ key, agent, model, sums, folder }) => {
    const values = sums.figures(price).result();
    switch (by) {
      case "model":
        return { ...values, agent, model };
      case "project": {
        const row = folder === undefined ? project.get(key) : undefined;
        return {
          ...values,
          project: key,
          name: folder === undefined ? String(row?.name) : name(folder),
          ...(row?.removed_at != null && { removed: true as const }),
        };
      }
      case "session":
        return {
          ...values,
          session: key,
          agent,
          title:
            folder === undefined
              ? String(session.get(key)?.title)
              : name(folder) + " · " + key.slice(-6),
        };
    }
  });
}

interface Reports {
  stored: StoredUsage;
  recent: WeakMap<NativeUsage[], Map<string, Report>>;
}

const reports = new WeakMap<DatabaseSync, Reports>();
const none: NativeUsage[] = [];
const retry = Symbol();

export async function usageReport(
  history: UsageHistory,
  params: Question,
  overrides: PriceRow[] = [],
  step = 10_000,
  now = () => performance.now(),
): Promise<Report> {
  const { db } = history;
  const { since, until, agent, project, by, offset } = params;
  if (project && !db.prepare("SELECT 1 FROM projects WHERE id = ?").get(project)) {
    throw new MethodError(errorCode.notFound, "There is no such folder.");
  }
  const reader = params.scope === "all" ? history.native : undefined;
  let permission = reader?.permissionRevision;
  let native = reader && (await reader.snapshot());
  const deadline = now() + 5000;
  function check() {
    if (now() >= deadline)
      throw new MethodError(
        errorCode.timedOut,
        "The usage report didn’t finish within 5 seconds. Try a shorter period.",
      );
  }
  let cache = reports.get(db);
  if (!cache) {
    cache = { stored: new StoredUsage(db), recent: new WeakMap() };
    if (!db.isTransaction) reports.set(db, cache);
  }
  const { stored, recent } = cache;
  for (;;) {
    if (permission !== reader?.permissionRevision) {
      permission = reader?.permissionRevision;
      native = await reader?.snapshot();
      check();
      continue;
    }
    const writes = stored.writes();
    const version = stored.version;
    const revision = history.revision;
    const changed = () =>
      version !== stored.version ||
      revision !== history.revision ||
      permission !== reader?.permissionRevision;
    const rows = native?.rows.length ? native.rows : none;
    const key = JSON.stringify([
      params,
      overrides,
      !!native?.scanning,
      writes,
      version,
      permission,
    ]);
    const pages = recent.get(rows) ?? new Map<string, Report>();
    const saved = pages.get(key);
    if (!db.isTransaction && saved) {
      pages.delete(key);
      pages.set(key, saved);
      return structuredClone(saved);
    }

    const totals = new Sums();
    const groups = new Map<string, Group>();
    const sessions = new Set<string>();
    const series = new Map<string, Sums[]>();
    const buckets = offset === 0 ? params.buckets : undefined;
    let bucket = 0;
    function include(
      part: Share,
      session = part.session,
      projectId = part.project,
      folder?: string,
    ) {
      const { agent: agentId, model, modelKey, at } = part;
      if ((agent && agent !== agentId) || (project && project !== projectId)) return;
      sessions.add(session);
      const key = by === "session" ? session : by === "project" ? projectId : modelKey;
      const groupId = by === "session" ? agentId + ":" + session : key;
      let group = groups.get(groupId);
      if (!group) {
        group = { key, agent: agentId, model, sums: new Sums(), folder };
        groups.set(groupId, group);
      }
      const turns = part.turnsFor(params);
      totals.include(part, turns);
      group.sums.include(part, by === "model" ? part.rows : turns);
      if (buckets) {
        while (bucket + 1 < buckets.length && at >= buckets[bucket + 1]!) bucket++;
        let line = series.get(agentId);
        if (!line && series.size < 64) {
          line = buckets.map(() => new Sums());
          series.set(agentId, line);
        }
        line?.[bucket]!.include(part, turns);
      }
    }
    const pause = async () => {
      await setImmediate();
      check();
      if (changed()) throw retry;
    };
    try {
      await stored.read(since, until, buckets, include, step, pause, !db.isTransaction);
      if (rows.length) {
        bucket = 0;
        await readNative(db, rows, params, buckets, include, step, pause);
      }
    } catch (error) {
      if (error !== retry) throw error;
    }
    check();
    if (changed()) continue;
    const price = prices(overrides);
    const sorted = [...groups.values()].sort((a, b) =>
      b.sums.size > a.sums.size ? 1 : b.sums.size < a.sums.size ? -1 : 0,
    );
    const end = offset + 200;
    const result = {
      ...(native?.scanning && { scanning: true }),
      totals: totals.figures(price).result(),
      sessions: sessions.size,
      ...(buckets && {
        trend: Array.from(series, ([agent, line]) => ({
          agent,
          values: line.map((item): [number | string, number | string] => {
            const figures = item.figures(price);
            return [
              exact(figures.size),
              exact(figures.reported + BigInt(figures.result().estimatedCostMicros)),
            ];
          }),
        })),
      }),
      rows: page(db, by, sorted.slice(offset, end), price),
      next: sorted.length > end && end <= 100_000 ? end : null,
      pricesAsOf,
      overridden: overrides.length,
    };
    check();
    if (!db.isTransaction && stored.writes() === writes) {
      pages.set(key, structuredClone(result));
      if (pages.size > 4) pages.delete(pages.keys().next().value!);
      recent.set(rows, pages);
    }
    return result;
  }
}
