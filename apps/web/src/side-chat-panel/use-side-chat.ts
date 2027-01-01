import type { Draft } from "../composer";
import {
  sideChatKeysFeature,
  quotePlacesFeature,
  type QuoteLink,
  type SideChat,
} from "@whaleshark/protocol";
import { useCallback, useEffect, useRef, useState } from "react";
import { hasFeature, mayHaveArrived, useConnection, useSource, type Outcome } from "../sessions";

/** How long Undo stays after a new side chat took the place of the one before. */
export const undoTime = 8000;

/** How old the agent's copy may be when the person begins to write a first question. */
const freshCopyMs = 10_000;

interface State {
  chat?: SideChat;
  stale?: boolean;
  failure?: string;
  /** The chat that the present one took the place of, while it can be brought back. */
  replaced?: string;
}

/** The side chat of a session, opened with this and again after each new connection. */
export function useSideChat(
  session: string,
  draft: Draft,
  target?: { chat?: string; legacy?: boolean },
) {
  const source = useSource();
  const connection = useConnection();
  const [state, setState] = useState<State>({});
  const calls = useRef(0);
  const taking = useRef(false);
  const openedAt = useRef(0);
  const latest = useRef(state);
  useEffect(() => {
    latest.current = state;
  }, [state]);

  const nextCall = useCallback(() => ++calls.current, []);
  useEffect(() => {
    return () => {
      nextCall();
    };
  }, [nextCall]);

  const take = useCallback(
    async function receive(
      asked: Promise<Outcome<SideChat>>,
      replaced?: string,
    ): Promise<Outcome<SideChat>> {
      const call = nextCall();
      taking.current = true;
      const outcome = await asked;
      if (call !== calls.current) return outcome;
      if (replaced && !outcome.ok && outcome.failure.code === "conflict")
        return receive(source.openSideChat(session));
      taking.current = false;
      if (outcome.ok) openedAt.current = Date.now();
      setState((before) => {
        if (!outcome.ok) return { ...before, failure: outcome.failure.message };
        const chat = outcome.value;
        if (chat.empty && chat.id === before.chat?.id) return { chat, replaced: before.replaced };
        return { chat, replaced };
      });
      return outcome;
    },
    [nextCall, source, session],
  );
  const open = useCallback(() => {
    setState((now) => ({ ...now, stale: true }));
    const key = draft.read().question?.key;
    const exact = target?.chat ?? latest.current.chat?.id;
    const request =
      target && (!target.legacy || exact)
        ? source.openSideChat(session, undefined, key, exact ? { chat: exact } : { create: true })
        : key
          ? source.openSideChat(session, undefined, key)
          : source.openSideChat(session);
    if (!key) return take(request);
    return take(request).then((result) => {
      if (result.ok && key === draft.read().question?.key)
        draft.finishQuestion(result.value.accepted === true);
      return result;
    });
  }, [source, session, take, draft, target]);

  const online = connection.source === "sample" || connection.live;
  const route =
    connection.source === "server" && connection.state.state === "connected"
      ? connection.state.connection
      : null;
  useEffect(() => {
    if (online && !latest.current.chat?.deleted) void open();
  }, [open, online, route]);

  const id = state.chat?.id;
  useEffect(() => {
    if (id === undefined) return;
    return source.watchSideChat(id, (chat) => {
      if (taking.current && chat.deleted) return;
      setState((now) => (now.chat?.id === id ? { ...now, chat } : now));
    });
  }, [source, id]);

  const { replaced } = state;
  useEffect(() => {
    if (!replaced) return;
    const timer = setTimeout(() => setState(({ replaced: _, ...rest }) => rest), undoTime);
    return () => clearTimeout(timer);
  }, [replaced]);

  const fail = ({ ok, ...rest }: Outcome<void>) => {
    const failure = "failure" in rest ? rest.failure.message : undefined;
    setState((now) => ({ ...now, failure }));
    return ok;
  };
  return {
    ...state,
    online,
    keyed: connection.source === "server" && hasFeature(connection, sideChatKeysFeature),
    open,
    renew: () => take(source.openSideChat(session, id), state.chat?.empty ? undefined : id),
    restore: (chat: string) => take(source.restoreSideChat(chat)),
    /** Has the agent read what the session said since, before a first question. */
    freshen() {
      if (!online || taking.current) return;
      if (
        state.stale ||
        (state.chat?.empty !== false && Date.now() - openedAt.current > freshCopyMs)
      )
        void open();
    },
    whileCurrent(send: () => void) {
      const call = calls.current;
      return () => {
        if (call === calls.current && latest.current.chat === state.chat) send();
      };
    },
    async ask(text: string, quotes: QuoteLink[], key?: string) {
      if (id === undefined) return false;
      const links =
        quotes.length && hasFeature(connection, quotePlacesFeature) ? quotes : undefined;
      const result = await (key
        ? source.askSideChat(id, text, links, key)
        : links
          ? source.askSideChat(id, text, links)
          : source.askSideChat(id, text));
      if (key && !result.ok && mayHaveArrived(result.failure)) {
        const current = source.getConnection();
        if (current.source === "server" && current.live && hasFeature(current, sideChatKeysFeature))
          void draft.checkQuestion(source, session);
        return;
      }
      const asked = fail(result);
      if (asked) setState(({ replaced: _, ...now }) => now);
      return asked;
    },
    async stop() {
      if (id !== undefined) fail(await source.stopSideChat(id));
    },
    async remove() {
      if (id !== undefined) fail(await source.deleteSideChat(id));
    },
    refuse: (failure: string) => setState((now) => ({ ...now, failure })),
  };
}
