import { hasFeature } from "./ready";
import { maxArchivedQueryLength, sessionSearchFeature } from "@whaleshark/protocol";
import { compareArchived, archiveHits, placeOf, type ArchivedPlace } from "./archived";
import { noArchived, type ArchivedList, type SessionSource } from "./data";
import type { Session } from "./model";
import { failed, ok, type Outcome } from "./project-actions";
import type { translated } from "./whole-id";

export interface ArchivePart {
  source: SessionSource;
  translate: ReturnType<typeof translated>;
  name: string;
  ready(): boolean;
  projectIdentity?(id: string): object | undefined;
  retired: AbortSignal;
}

const newest = (a: Session, b: Session) => compareArchived(placeOf(a), placeOf(b));
const list = (part: ArchivePart) => part.source.getState()?.archived ?? noArchived;

function frontier(parts: ArchivePart[]) {
  let cutoff: ArchivedPlace | undefined;
  let limit: ArchivePart | undefined;
  const first: ArchivePart[] = [];
  const retry: ArchivePart[] = [];
  for (const part of parts) {
    if (!part.ready()) continue;
    const page = list(part);
    if (page.failure) {
      retry.push(part);
      continue;
    }
    if (!page.more) continue;
    if (!page.next) {
      first.push(part);
      continue;
    }
    const next = { ...page.next, id: part.translate.key(page.next.id) };
    if (!cutoff || compareArchived(next, cutoff) < 0) {
      cutoff = next;
      limit = part;
    }
  }
  return { cutoff, limit, first, retry };
}

function loadPage(part: ArchivePart) {
  return new Promise<void>((resolve) => {
    const done = () => {
      if (!part.retired.aborted && list(part).loading) return;
      stop();
      off();
      part.retired.removeEventListener("abort", done);
      resolve();
    };
    const stop = part.source.subscribe(done);
    const off = part.source.subscribeConnection(done);
    part.retired.addEventListener("abort", done);
    part.source.loadArchived();
    done();
  });
}

export function mergedArchive(included: () => ArchivePart[], changed: () => void) {
  let turn = Promise.resolve();
  let generation = 0;
  let loading = false;
  let search = 0;
  let searchRevision = 0;
  let searching: ArchivePart | undefined;
  let searchFailure: string | undefined;
  function supersede() {
    if (searching) void searching.source.searchArchived("");
    if (searchFailure) {
      searchFailure = undefined;
      changed();
    }
    return ++search;
  }
  function serial<T>(run: () => Promise<T>) {
    const result = turn.then(run);
    turn = result.then(
      () => {},
      () => {},
    );
    return result;
  }
  function refreshSearch() {
    searchRevision++;
    supersede();
  }
  return {
    refreshSearch,
    reset() {
      generation++;
      refreshSearch();
      loading = false;
    },
    snapshot(): ArchivedList {
      const parts = included();
      const { first, cutoff, limit, retry } = frontier(parts);
      const incomplete = parts
        .filter((part) => !part.ready() || list(part).failure)
        .map((part) => part.name);
      const sessions = first.length
        ? []
        : parts
            .flatMap((part) => list(part).sessions.map(part.translate.session))
            .filter((row) => !cutoff || compareArchived(placeOf(row), cutoff) <= 0)
            .sort(newest);
      return {
        sessions,
        incomplete,
        searchFailure,
        searchRevision,
        loaded: !first.length,
        more: !!(first.length || limit),
        full: !first.length && !!limit && list(limit).full,
        loading,
        failure: retry.length
          ? {
              message: retry
                .map((part) => part.name + ": " + list(part).failure!.message)
                .join(" "),
            }
          : null,
      };
    },
    loadArchived(retryFailed = false) {
      if (loading) return;
      const { first, limit, retry } = frontier(included());
      const next = retryFailed
        ? retry
        : first.length
          ? first
          : limit && !list(limit).full
            ? [limit]
            : [];
      if (!next.length) return;
      loading = true;
      changed();
      const token = generation;
      void serial(async () => {
        for (const part of next) {
          if (token !== generation) return;
          if (part.ready()) await loadPage(part);
        }
        if (token === generation) {
          loading = false;
          changed();
        }
      });
    },
    searchArchived(text: string): Promise<Outcome<readonly Session[]> | null> {
      const token = supersede();
      const query = Array.from(text.trim()).slice(0, maxArchivedQueryLength).join("");
      if (!query) return Promise.resolve(ok([]));
      return serial(async () => {
        const found: Session[] = [];
        const older = new Set<string>();
        const errors: string[] = [];
        let answered = false;
        for (const part of included()) {
          if (token !== search) return null;
          if (!part.ready()) continue;
          searching = part;
          const result = await part.source.searchArchived(query);
          searching = undefined;
          if (token !== search || result === null) return null;
          if (result.ok) {
            answered = true;
            const rows = result.value.map(part.translate.session);
            if (!hasFeature(part.source.getConnection(), sessionSearchFeature)) {
              for (const row of rows) older.add(row.machine);
            }
            found.push(...rows);
          } else errors.push(part.name + ": " + result.failure.message);
        }
        if (token !== search) return null;
        if (errors.length) {
          searchFailure = errors.join(" ");
          changed();
          if (!answered) return failed<readonly Session[]>(searchFailure);
        }
        return ok(archiveHits(found.sort(newest), query, older));
      });
    },
  };
}
