import {
  errorCode,
  favoritesEntityId,
  type Entity,
  type FavoriteModel,
  type Params,
} from "@whaleshark/protocol";
import { chosenModel } from "../agent-line/choices";
import type { RequestOutcome } from "../desktop/server";
import { useState, useSyncExternalStore } from "react";
import type { ConnectionStatus, SessionSource } from "../sessions";

type Method = "favorites.add" | "favorites.remove";
type Request = <M extends Method>(method: M, params: Params<M>) => Promise<RequestOutcome<M>>;

export const fullText = "There is no room for another favorite model. Remove one first.";
export const refusedText = "The server did not change this favorite.";
export const unansweredText = "Could not reach the server to change this favorite.";

/** The errors that say the server will never take the same model. */
const finalRefusals: readonly string[] = [
  errorCode.invalidParams,
  errorCode.notAllowed,
  errorCode.limitReached,
];

const same = (a: FavoriteModel) => (b: FavoriteModel) => a.agent === b.agent && a.model === b.model;

export const isFavorite = (favorites: readonly FavoriteModel[], item: FavoriteModel) =>
  favorites.some(same(item));

export const browserKey = (machine = "local") => "whaleshark.favoriteModels." + machine;

export function readBrowserFavorites(key: string): FavoriteModel[] {
  try {
    const rows: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(rows)
      ? rows.filter(
          (row: unknown): row is FavoriteModel =>
            typeof row === "object" &&
            row !== null &&
            "agent" in row &&
            "model" in row &&
            "name" in row &&
            typeof row.agent === "string" &&
            typeof row.model === "string" &&
            typeof row.name === "string" &&
            (!("provider" in row) || typeof row.provider === "string") &&
            chosenModel(row.agent, row.model) !== null,
        )
      : [];
  } catch {
    return [];
  }
}

/** Gives whether the browser kept the list. */
function writeBrowserFavorites(key: string, favorites: readonly FavoriteModel[]): boolean {
  try {
    if (favorites.length) localStorage.setItem(key, JSON.stringify(favorites));
    else localStorage.removeItem(key);
    return true;
  } catch {
    return false;
  }
}

export function toggleBrowserFavorite(
  key: string,
  favorites: FavoriteModel[],
  item: FavoriteModel,
) {
  const next = isFavorite(favorites, item)
    ? favorites.filter((row) => !same(item)(row))
    : [...favorites, item];
  writeBrowserFavorites(key, next);
  return next;
}

/** The favorite models a server keeps, and the move of the browser's list to it. */
export function createFavorites(request: Request, key: string) {
  let shared = false;
  let connection: number | undefined;
  let held: readonly FavoriteModel[] = [];
  let seq = -1;
  let changes: readonly { item: FavoriteModel; starred: boolean }[] = [];
  let shown: readonly FavoriteModel[] | undefined;
  let read = false;
  const listeners = new Set<() => void>();

  function publish() {
    const removed = changes.filter(({ starred }) => !starred).map(({ item }) => item);
    const added = changes
      .filter(({ item, starred }) => starred && !isFavorite(held, item))
      .map(({ item }) => item);
    shown = shared ? [...held.filter((row) => !isFavorite(removed, row)), ...added] : undefined;
    for (const listener of listeners) listener();
  }

  /**
   * Adds the browser's list to the server's. Each model leaves the browser before it is sent, and
   * comes back only when it surely did not arrive, so that no later move can bring back a model
   * that was removed in the meantime.
   */
  async function move(on: number) {
    while (connection === on) {
      const [item, ...rest] = readBrowserFavorites(key);
      if (!item || !writeBrowserFavorites(key, rest)) return;
      const reply = await request("favorites.add", item);
      if (
        reply.outcome === "error"
          ? !finalRefusals.includes(reply.code)
          : reply.outcome === "failure" && reply.reason === "not_connected"
      ) {
        writeBrowserFavorites(key, [item, ...readBrowserFavorites(key)]);
        return;
      }
    }
  }

  return {
    /** Undefined until the server is known to keep favorites. */
    models: () => shown,
    /** Whether the server keeps favorites and has not told them yet. */
    loading: () => connection !== undefined && shared && !read,
    subscribe(this: void, listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    apply(entities: readonly Entity[], reset = false) {
      if (reset) {
        held = [];
        seq = -1;
        read = true;
      }
      let changed = reset;
      for (const entity of entities) {
        if (entity.kind !== "favorites" || entity.id !== favoritesEntityId || entity.seq <= seq)
          continue;
        held = entity.data.models;
        seq = entity.seq;
        changed = true;
      }
      if (changed) publish();
    },
    sync(status: ConnectionStatus) {
      const state = status.source === "server" && status.live ? status.state : undefined;
      const next = state?.state === "connected" ? state : undefined;
      if (next?.connection === connection) return;
      connection = next?.connection;
      if (!next) return;
      shared = next.features.includes("favorites");
      publish();
      if (shared) void move(next.connection);
    },
    /** Stars or unstars a model at once. Gives the reason when the server did not take it. */
    async toggle({ agent, model, name, provider }: FavoriteModel): Promise<string | undefined> {
      const item = { agent, model, name, ...(provider && { provider }) };
      const change = { item, starred: !isFavorite(shown ?? [], item) };
      writeBrowserFavorites(
        key,
        readBrowserFavorites(key).filter((row) => !same(item)(row)),
      );
      changes = [...changes.filter((row) => !same(item)(row.item)), change];
      publish();
      const reply = await (change.starred
        ? request("favorites.add", item)
        : request("favorites.remove", { agent, model }));
      const latest = changes.includes(change);
      changes = changes.filter((row) => row !== change);
      publish();
      if (reply.outcome === "result" || !latest) return undefined;
      if (reply.outcome === "failure") return unansweredText;
      return reply.code === errorCode.limitReached ? fullText : refusedText;
    },
  };
}
export type Favorites = ReturnType<typeof createFavorites>;

const noFavorites = () => () => {};

/** The favorite models of the source's server, or of this browser for a server that keeps none. */
export function useModelFavorites(source: SessionSource) {
  const key = browserKey(source.machineId);
  const [kept, setKept] = useState(() => readBrowserFavorites(key));
  const shared = useSyncExternalStore(source.favorites?.subscribe ?? noFavorites, () =>
    source.favorites?.models(),
  );
  const loading = useSyncExternalStore(
    source.favorites?.subscribe ?? noFavorites,
    () => source.favorites?.loading() ?? false,
  );
  const [refused, setRefused] = useState<string>();
  async function toggleFavorite(item: FavoriteModel) {
    if (!shared || !source.favorites) {
      setKept(toggleBrowserFavorite(key, kept, item));
      return;
    }
    setRefused(undefined);
    const reason = await source.favorites.toggle(item);
    if (reason) setRefused(reason);
  }
  return { favorites: shared ?? kept, loading, toggleFavorite, refused, setRefused };
}
