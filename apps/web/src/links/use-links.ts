import type { Params, Result, SessionLinks } from "@whaleshark/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { useConnection, useSource, type SessionSource } from "../sessions/data";
import { ready } from "../sessions/merged-source";
import type { Session } from "../sessions/model";
import { appFailures, failed, type Outcome } from "../sessions/project-actions";

type Problem = Result<"links.refresh">["problems"][number];
interface Held {
  source: SessionSource;
  session: string;
  links: SessionLinks;
  problems: readonly Problem[];
}

const readAgainMs = 15_000;

let last: Held | null = null;

export interface LinksState {
  links: SessionLinks | null;
  problems: readonly Problem[];
  failure: string | null;
  refreshing: boolean;
  connected: boolean;
  refresh: (force?: boolean) => Promise<void>;
  reload: () => Promise<void>;
  get: (params: Omit<Params<"links.get">, "session">) => Promise<Outcome<Result<"links.get">>>;
  add: (params: Omit<Params<"links.add">, "session">) => Promise<Outcome<Result<"links.add">>>;
  remove: (
    params: Omit<Params<"links.remove">, "session">,
  ) => Promise<Outcome<Result<"links.remove">>>;
}

export function useLinks(session: Session): LinksState {
  const source = useSource();
  const connection = useConnection();
  const connected = ready(connection);
  const { id } = session;
  const [held, setHeld] = useState<Held | null>(last);
  const [failure, setFailure] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const shown = held?.source === source && held.session === id ? held : null;

  const keep = useCallback(
    (links: SessionLinks, problems?: readonly Problem[]) => {
      if (!mounted.current || source.getConnection() !== connection) return;
      const { pulls, issues, stacks } = links;
      const same = last?.source === source && last.session === id;
      last = {
        source,
        session: id,
        links: { pulls, issues, stacks },
        problems: problems ?? (same ? last!.problems : []),
      };
      setHeld(last);
      setFailure(null);
    },
    [source, connection, id],
  );
  const reload = useCallback(async () => {
    const outcome = await source.links("links.list", { session: id });
    if (outcome.ok) keep(outcome.value);
    else if (mounted.current) setFailure(outcome.failure.message);
  }, [source, id, keep]);
  const refresh = useCallback(
    async (force = false) => {
      setRefreshing(true);
      const outcome = await source.links("links.refresh", {
        session: id,
        ...(force && { force }),
      });
      if (!mounted.current) return;
      setRefreshing(false);
      if (outcome.ok) keep(outcome.value, outcome.value.problems);
      else setFailure(outcome.failure.message);
    },
    [source, id, keep],
  );

  useEffect(() => {
    if (!connected) return;
    void reload();
    void refresh();
    const focused = () => void refresh();
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void reload();
    }, readAgainMs);
    window.addEventListener("focus", focused);
    return () => {
      clearInterval(timer);
      window.removeEventListener("focus", focused);
    };
  }, [connected, reload, refresh]);

  const summary = JSON.stringify([session.links, session.pullRequest]);
  const summarySeen = useRef(summary);
  useEffect(() => {
    if (summarySeen.current === summary) return;
    summarySeen.current = summary;
    if (connected) void reload();
  }, [summary, connected, reload]);

  const get: LinksState["get"] = useCallback(
    (params) => source.links("links.get", { ...params, session: id }),
    [source, id],
  );
  const add: LinksState["add"] = async (params) => {
    if (!connected) return failed(appFailures.not_connected);
    const outcome = await source.links("links.add", { ...params, session: id });
    if (outcome.ok) keep(outcome.value.links);
    return outcome;
  };
  const remove: LinksState["remove"] = async (params) => {
    if (!connected) return failed(appFailures.not_connected);
    const outcome = await source.links("links.remove", { ...params, session: id });
    if (outcome.ok) keep(outcome.value.links);
    return outcome;
  };
  return {
    links: shown?.links ?? null,
    problems: shown?.problems ?? [],
    failure,
    refreshing,
    connected,
    refresh,
    reload,
    get,
    add,
    remove,
  };
}
