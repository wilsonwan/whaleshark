import {
  errorCode,
  maxFindPaths,
  sideChatTitle,
  type SideChatSummary,
  type SideChat,
} from "@whaleshark/protocol";
import type { SessionSource } from "./data";
import type { TimelineItem } from "../timeline";
import { failed, ok } from "./project-actions";

const sideReplyDelay = 400;

export const sideReply = "Yes. The files in this session say the same.";

type Unplaced<Item> = Item extends unknown ? Omit<Item, "seq" | "rev"> : never;
type Written = Unplaced<
  | Extract<TimelineItem, { kind: "user" | "agent" }>
  | Exclude<Extract<TimelineItem, { kind: "turn-end" }>, { outcome: "failed" }>
>;

type SideChatSource = Pick<
  SessionSource,
  | "listSideChats"
  | "watchSideChatList"
  | "findChats"
  | "openSideChat"
  | "sideChatReceived"
  | "askSideChat"
  | "stopSideChat"
  | "deleteSideChat"
  | "restoreSideChat"
  | "watchSideChat"
>;

/** The side chats of the mock source, which answer each question with the same words. */
export function mockSideChats(
  /** Why the session cannot have one now. */
  refusal: (session: string) => string | undefined,
  write: (chat: string, item: Written) => void,
  /** Whether the timeline of the chat is subscribed to. */
  followed: (chat: string) => boolean,
): SideChatSource & { close: () => void } {
  const lists = new Map<string, Set<() => void>>();
  const summaries = new Map<string, SideChatSummary>();
  const independent = new Set<string>();
  const created = new Map<string, number>();
  const titles = new Map<string, string>();
  const questions = new Map<string, string>();
  const chats = new Map<string, SideChat>();
  const answers = new Map<string, ReturnType<typeof setTimeout>>();
  const watchers = new Map<string, Set<(chat: SideChat) => void>>();
  let made = 0;
  let lastCreated = 0;
  const gone = () => failed<never>("This side chat no longer exists.", errorCode.notFound);
  const current = (session: string) =>
    [...chats.values()].find(
      (chat) => chat.session === session && !chat.deleted && !independent.has(chat.id),
    );
  const kept = (id: string) => {
    const chat = chats.get(id);
    return chat?.deleted ? undefined : chat;
  };
  function change(chat: SideChat, update: Partial<SideChat>) {
    const next = { ...chat, ...update };
    chats.set(chat.id, next);
    for (const listener of lists.get(chat.session) ?? []) listener();
    if (followed(chat.id)) for (const watcher of watchers.get(chat.id) ?? []) watcher(next);
    return next;
  }
  function end(id: string, outcome: "answered" | "stopped") {
    const chat = chats.get(id);
    clearTimeout(answers.get(id));
    if (!answers.delete(id) || !chat) return;
    const time = Date.now();
    if (outcome === "stopped") write(id, { id: `end-${++made}`, kind: "turn-end", outcome, time });
    else
      write(id, {
        id: `answer-${++made}`,
        kind: "agent",
        author: "Mock agent",
        model: null,
        text: sideReply,
        streaming: false,
        time,
      });
    const summary = summaries.get(id);
    if (summary) summary.state = outcome === "answered" ? "done" : "stopped";
    change(chat, { working: false });
  }
  function remove(chat: SideChat) {
    end(chat.id, "stopped");
    change(chats.get(chat.id)!, { deleted: true });
  }
  return {
    listSideChats(session, archived = false) {
      return Promise.resolve(
        ok(
          [...summaries.values()]
            .filter((row) => row.session === session && chats.get(row.id)?.deleted === archived)
            .sort((a, b) => b.created - a.created || a.id.localeCompare(b.id))
            .map((row) => ({ ...row })),
        ),
      );
    },
    watchSideChatList(session, listener) {
      const listeners = lists.get(session) ?? new Set();
      lists.set(session, listeners.add(listener));
      return () => {
        listeners.delete(listener);
      };
    },
    async findChats(query) {
      const needle = query.toLowerCase();
      const rows = [...titles].flatMap(([id, title]) => {
        const chat = kept(id);
        return chat && title.toLowerCase().includes(needle)
          ? [{ id, session: chat.session, title }]
          : [];
      });
      const prefix = (title: string) => Number(title.toLowerCase().startsWith(needle));
      rows.sort((a, b) => prefix(b.title) - prefix(a.title));
      return ok({ chats: rows.slice(0, maxFindPaths) });
    },
    openSideChat(session, replace, check, target) {
      const refused = refusal(session);
      if (refused) return Promise.resolve(failed(refused, errorCode.notAllowed));
      const open = !target
        ? current(session)
        : "chat" in target
          ? chats.get(target.chat)
          : undefined;
      if (target && "chat" in target && open?.session !== session) return Promise.resolve(gone());
      if (replace && open?.id !== replace)
        return Promise.resolve(failed("The side chat has changed.", errorCode.conflict));
      if (open && !replace)
        return Promise.resolve(
          ok(check ? { ...open, accepted: questions.get(check) === session } : open),
        );
      if (open) remove(open);
      const chat: SideChat = {
        id: `side-${++made}`,
        session,
        working: false,
        empty: true,
        costsMore: false,
        deleted: false,
      };
      chats.set(chat.id, chat);
      lastCreated = Math.max(lastCreated + 1, Date.now());
      created.set(chat.id, lastCreated);
      if (target) independent.add(chat.id);
      return Promise.resolve(ok(chat));
    },
    sideChatReceived: (session, key) => Promise.resolve(ok(questions.get(key) === session)),
    askSideChat(id, text, quotes, key) {
      const chat = kept(id);
      if (!chat) return Promise.resolve(gone());
      if (key && questions.get(key) === chat.session) return Promise.resolve(ok(undefined));
      if (chat.working)
        return Promise.resolve(failed("The side chat is still answering.", errorCode.sessionBusy));
      if (key) questions.set(key, chat.session);
      if (chat.empty)
        titles.set(id, Array.from(text.trim().replace(/\s+/gu, " ")).slice(0, 120).join(""));
      write(id, {
        id: key ?? `question-${++made}`,
        kind: "user",
        text,
        ...(quotes && { quotes }),
        time: Date.now(),
      });
      summaries.set(id, {
        id,
        session: chat.session,
        created: created.get(id)!,
        title: summaries.get(id)?.title ?? sideChatTitle(text),
        state: "working",
      });
      change(chat, { working: true, empty: false });
      answers.set(
        id,
        setTimeout(() => end(id, "answered"), sideReplyDelay),
      );
      return Promise.resolve(ok(undefined));
    },
    stopSideChat(id) {
      if (!kept(id)) return Promise.resolve(gone());
      end(id, "stopped");
      return Promise.resolve(ok(undefined));
    },
    deleteSideChat(id) {
      const chat = kept(id);
      if (!chat) return Promise.resolve(gone());
      remove(chat);
      return Promise.resolve(ok(undefined));
    },
    restoreSideChat(id) {
      const chat = chats.get(id);
      if (!chat) return Promise.resolve(gone());
      const newer = current(chat.session);
      if (!independent.has(id) && newer && newer !== chat) {
        if (!newer.empty)
          return Promise.resolve(
            failed("The newer side chat already has a question.", errorCode.conflict),
          );
        remove(newer);
      }
      return Promise.resolve(ok(change(chat, { deleted: false })));
    },
    watchSideChat(id, listener) {
      const set = watchers.get(id) ?? new Set();
      watchers.set(id, set.add(listener));
      const chat = chats.get(id);
      if (chat && !chat.empty) listener(chat);
      return () => {
        set.delete(listener);
      };
    },
    close: () => {
      for (const timer of answers.values()) clearTimeout(timer);
      answers.clear();
    },
  };
}
