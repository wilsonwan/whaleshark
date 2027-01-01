import { basename } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { setImmediate } from "node:timers/promises";
import {
  errorCode,
  resolveModels,
  type ModelAlias,
  type PriceRow,
  type Result,
} from "@whaleshark/protocol";
import { MethodError } from "../method-error.ts";
import { exact, modelKeyOf } from "./figures.ts";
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
  customPrice?: boolean;
}

const pageSize = 200;
const savedRows = 2000;

interface SavedReport extends Pick<Report, "totals" | "sessions" | "trend" | "overridden"> {
  first: number;
  count: number;
  groups: (Omit<Group, "sums"> & { values: Report["totals"] })[];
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
  { by, offset }: Question,
  saved: SavedReport,
  scanning?: boolean,
): Report {
  const project = db.prepare("SELECT name, removed_at FROM projects WHERE id = ?");
  const session = db.prepare(
    "SELECT title FROM sessions WHERE id = ?1 UNION ALL SELECT title FROM removed_sessions WHERE id = ?1",
  );
  const end = offset + pageSize;
  const groups = saved.groups.slice(offset - saved.first, end - saved.first);
  const rows = groups.map(({ key, agent, model, values: stored, folder, customPrice }) => {
    const values = stored.speed ? { ...stored, speed: { ...stored.speed } } : stored;
    switch (by) {
      case "model":
        return { ...values, agent, model, ...(customPrice && { customPrice: true as const }) };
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
  return {
    ...(scanning && { scanning: true }),
    totals: { ...saved.totals, ...(saved.totals.speed && { speed: { ...saved.totals.speed } }) },
    sessions: saved.sessions,
    ...(offset === 0 && saved.trend && { trend: structuredClone(saved.trend) }),
    rows,
    next: saved.count > end && end <= 100_000 ? end : null,
    pricesAsOf,
    overridden: saved.overridden,
  };
}

interface Reports {
  stored: StoredUsage;
  recent: WeakMap<NativeUsage[], Map<string, SavedReport>>;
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
  aliases: ModelAlias[] = [],
): Promise<Report> {
  const { db } = history;
  const { offset, ...question } = params;
  const { since, until, agent, project, by } = question;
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
    const rows = native?.rows.length ? native.rows : none;
    const current = () => stored.revision(rows.length > 0, by === "project" || !!project);
    const version = current();
    const revision = history.revision;
    const changed = () =>
      version !== current() ||
      revision !== history.revision ||
      permission !== reader?.permissionRevision;
    const key = JSON.stringify([
      question,
      Math.floor(offset / savedRows),
      overrides,
      aliases,
      version,
      permission,
    ]);
    const answers = recent.get(rows) ?? new Map<string, SavedReport>();
    const saved = answers.get(key);
    if (
      !db.isTransaction &&
      saved &&
      offset >= saved.first &&
      offset + pageSize <= saved.first + savedRows
    ) {
      answers.delete(key);
      answers.set(key, saved);
      return page(db, params, saved, native?.scanning);
    }

    const resolve = resolveModels(aliases);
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
      const { agent: agentId, at } = part;
      const model = resolve(agentId, part.model);
      const modelKey = model === part.model ? part.modelKey : modelKeyOf(agentId, model);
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
      totals.include(part, turns, model, modelKey);
      group.sums.include(
        part,
        by === "model" ? (aliases.length ? part.modelTurns(model, resolve) : part.rows) : turns,
        model,
        modelKey,
      );
      if (buckets) {
        while (bucket + 1 < buckets.length && at >= buckets[bucket + 1]!) bucket++;
        let line = series.get(agentId);
        if (!line && series.size < 64) {
          line = buckets.map(() => new Sums());
          series.set(agentId, line);
        }
        line?.[bucket]!.include(part, turns, model, modelKey);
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
    const report = {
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
      overridden: overrides.length,
      first: offset,
      count: sorted.length,
      groups: sorted
        .slice(offset, offset + savedRows)
        .map(({ key, agent, model, folder, sums }) => {
          const figures = sums.figures(price);
          return {
            key,
            agent,
            model,
            folder,
            customPrice: figures.customPrice,
            values: figures.result(),
          };
        }),
    };
    const result = page(db, params, report, native?.scanning);
    check();
    if (!db.isTransaction) {
      answers.set(key, report);
      if (answers.size > 4) answers.delete(answers.keys().next().value!);
      recent.set(rows, answers);
    }
    return result;
  }
}
