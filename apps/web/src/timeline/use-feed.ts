import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { useAgentLooks } from "../agent-line";
import { capabilitiesOf, useCapabilities } from "../new-session/agents";
import { useConnection, useSource, type SessionSource, type Session } from "../sessions";
import { commandFailed, openFeed, type Feed, type FeedView } from "./feed";
import { emptyTimeline, type HeldTimeline } from "./merge";
import type { SubagentItem } from "./model";
import { replyNameFor, type AgentNames } from "./reply-name";

const announcementsKept = 3;

export function useFeed(session: string, hidesSteps = false, names?: AgentNames) {
  const source = useSource();
  const agentNames = useEffectEvent(() => names);
  const [held, setHeld] = useState<{
    source: SessionSource;
    session: string;
    feed: Feed;
    view: FeedView;
  } | null>(null);
  const [said, setSaid] = useState<ReadonlyArray<{ key: number; text: string }>>([]);

  const isSilent = useRef(hidesSteps);
  useLayoutEffect(() => {
    if (hidesSteps && !isSilent.current)
      setSaid((list) => list.filter(({ text }) => text !== commandFailed));
    isSilent.current = hidesSteps;
  }, [hidesSteps]);

  useEffect(() => {
    let key = 0;
    const opened = openFeed(source, session, {
      agentNames: () => agentNames(),
      announce: (text) =>
        setSaid((list) => [...list, { key: ++key, text }].slice(-announcementsKept)),
      hidesSteps: () => isSilent.current,
    });
    const update = () => setHeld({ source, session, feed: opened, view: opened.getView() });
    const unsubscribe = opened.subscribe(update);
    update();
    return () => {
      unsubscribe();
      opened.close();
    };
  }, [source, session]);
  const current = held?.source === source && held.session === session ? held : null;
  const feed = current?.feed;
  const view = current?.view ?? { timeline: emptyTimeline, loadingOlder: false, reloads: 0 };
  const loadOlder = useCallback(() => feed?.loadOlder(), [feed]);
  const loadAll = useCallback(() => feed?.loadAll(), [feed]);
  const loadTo = useCallback((seq: number) => feed?.loadTo(seq) ?? false, [feed]);
  return { view, feed, said, loadOlder, loadAll, loadTo };
}

export function useConversationFeed(
  session: Session,
  side?: { id: string; agent: string | undefined },
  hidesSteps = false,
) {
  const { agent: id, agentName: name } = session;
  const { id: chat, agent: current } = side ?? session;
  const look = useAgentLooks();
  const feed = useFeed(chat, hidesSteps, { current, look });
  const { catchingUp } = feed.view;
  const { switches, ranges } = feed.view.timeline;
  const agent = useMemo(
    () => ({
      id,
      name,
      replyName: replyNameFor({ switches, ranges, catchingUp }, { current, look }),
    }),
    [id, name, switches, ranges, catchingUp, current, look],
  );
  return { ...feed, agent };
}

export function useSubagentStop({ id, agent }: Session, feed: Feed | undefined, reloads: number) {
  const source = useSource();
  const connection = useConnection();
  const { stopSubagent } = useCapabilities(source, agent);
  return useMemo(() => {
    if (!feed) return null;
    let route: [string, number] | null = null;
    if (connection.source === "server") {
      if (connection.state.state !== "connected") return null;
      route = [connection.state.machine, connection.state.connection];
    }
    return {
      key: JSON.stringify([id, agent, route, reloads]),
      enabled: stopSubagent && (connection.source !== "server" || connection.live),
      stop(item: SubagentItem) {
        const latest = feed.latest(item.id);
        const current = source.getState()?.sessions.find((session) => session.id === id);
        if (
          source.getConnection() !== connection ||
          current?.agent !== agent ||
          !capabilitiesOf(source, agent).stopSubagent ||
          feed.getView().reloads !== reloads ||
          latest?.kind !== "subagent" ||
          latest.status !== "running" ||
          (item.awaited && !latest.awaited) ||
          latest.seq !== item.seq
        )
          return;
        return source.stopSubagent(id, item.id);
      },
    };
  }, [source, connection, id, agent, stopSubagent, feed, reloads]);
}

/**
  Loads earlier pages while more are wanted, one at a time. A page that does not arrive stops
  it until a retry.
*/
export function useEarlier(
  { loaded, from, hasOlder }: HeldTimeline,
  loading: boolean,
  wanted: boolean,
  loadOlder: () => void,
) {
  const [asked, setAsked] = useState<number>();
  const due = wanted && loaded && hasOlder && !loading;
  const failed = due && asked === from;
  useEffect(() => {
    if (!due || asked === from) return;
    setAsked(from);
    loadOlder();
  }, [due, asked, from, loadOlder]);
  return { failed, retry: () => setAsked(undefined) };
}
