import { randomUUID } from "node:crypto";
import { itemContentSchema, maxQuickReplyLength, type EventData } from "@whaleshark/protocol";
import type { AdapterAttachment, AdapterEvent, AdapterSession } from "../adapter.ts";
import { GivenSecrets } from "../given-secrets.ts";
import type { UsageTurn } from "../usage/history.ts";
import { openCopy } from "./open-copy.ts";
import type { SideChatsOptions } from "./side-chats.ts";

export const quickNote =
  "A short reply is being given beside this message. Keep working, act on any changes, and answer the person's questions in your next words to them.\n";

type Reply = EventData<"quickReplies.changed">;
type Listener = (reply: Reply) => void;
type Progress = () => { step?: string; tool?: string; last?: string };
interface Question {
  message: string;
  text: string;
  files: AdapterAttachment[];
  canReply: () => boolean;
  progress: Progress;
}
interface Writing {
  reply: Reply;
  waiting: Question[];
  resume?: () => void;
  finish: (success?: boolean) => void;
}

export class QuickReplies {
  #options: SideChatsOptions;
  #writing = new Map<string, Writing>();
  #listeners = new Map<string, Set<Listener>>();
  #closing = new Set<Promise<void>>();

  constructor(options: SideChatsOptions) {
    this.#options = options;
    options.store.db.exec(`CREATE TABLE IF NOT EXISTS quick_replies (
      session TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
      message TEXT NOT NULL, text TEXT NOT NULL, PRIMARY KEY(session,message)
    ) STRICT, WITHOUT ROWID`);
  }

  copy(from: string, to: string) {
    this.#options.store.db
      .prepare(`INSERT INTO quick_replies(session,message,text)
      SELECT ?,message,text FROM quick_replies WHERE session=? AND message IN
        (SELECT id FROM timeline_items WHERE session_id=?)`)
      .run(to, from, to);
  }

  subscribe(session: string, send: Listener) {
    const listeners = this.#listeners.get(session) ?? new Set<Listener>();
    this.#listeners.set(session, listeners.add(send));
    for (const row of this.#options.store.db
      .prepare("SELECT message,text FROM quick_replies WHERE session=?")
      .iterate(session))
      send({ session, message: String(row.message), text: String(row.text), complete: true });
    const live = this.#writing.get(session);
    if (live?.reply.text) send(live.reply);
    return () => {
      listeners.delete(send);
      if (!listeners.size) this.#listeners.delete(session);
    };
  }

  #publish(reply: Reply) {
    for (const send of this.#listeners.get(reply.session) ?? []) send(reply);
  }

  edited(session: string, message: string) {
    const live = this.#writing.get(session);
    if (live?.reply.message === message) live.finish();
    const result = this.#options.store.db
      .prepare("DELETE FROM quick_replies WHERE session=? AND message=?")
      .run(session, message);
    if (result.changes) this.#publish({ session, message, text: "", complete: true });
  }

  referenced(session: string) {
    this.#writing.get(session)?.resume?.();
  }

  ask(session: string, question: Question) {
    const live = this.#writing.get(session);
    if (live) live.waiting.push(question);
    else this.#start(session, [question]);
  }

  end(session: string) {
    const live = this.#writing.get(session);
    if (!live) return;
    live.waiting = [];
    if (!live.reply.text.trim()) live.finish();
  }

  cancel(session: string) {
    const live = this.#writing.get(session);
    if (live) {
      live.waiting = [];
      live.finish();
    }
  }

  async close() {
    for (const session of this.#writing.keys()) this.cancel(session);
    await Promise.all(this.#closing);
  }

  #track(work: Promise<void>) {
    this.#closing.add(work);
    void work.finally(() => this.#closing.delete(work));
  }

  #start(session: string, questions: Question[]) {
    const { clock, store } = this.#options;
    const { message, canReply, progress } = questions.at(-1)!;
    if (!canReply()) return;
    let agent: AdapterSession | undefined;
    const controller = new AbortController();
    const current = () => !controller.signal.aborted;
    let opening = false;
    const release = () => {
      this.#writing.delete(session);
      if (live.waiting.length) this.#start(session, live.waiting);
    };
    const live: Writing = {
      reply: { session, message, text: "", complete: false },
      waiting: [],
      finish: (success = false) => {
        if (!current()) return;
        controller.abort();
        live.resume?.();
        clock.clearTimeout(timer);
        if (agent)
          this.#track(
            agent
              .close()
              .catch(() => {})
              .then(release),
          );
        let text = success ? live.reply.text.trim() : "";
        if (text) {
          try {
            store.db
              .prepare("INSERT OR REPLACE INTO quick_replies(session,message,text) VALUES(?,?,?)")
              .run(session, message, text);
          } catch {
            text = "";
          }
        }
        if (live.reply.text) this.#publish({ session, message, text, complete: true });
        live.reply = { ...live.reply, text: "" };
        if (!opening && !agent) release();
      },
    };
    this.#writing.set(session, live);
    const timer = clock.setTimeout(() => live.finish(), 45000);
    const run = async () => {
      const { source, adapters, emptyTools, usage } = this.#options;
      let original = source(session);
      if (!original.session.reference) {
        await new Promise<void>((resolve) => {
          live.resume = resolve;
        });
        if (!current()) return;
        original = source(session);
      }
      const record = original.session;
      const adapter = adapters.find((candidate) => candidate.id === record.agent);
      if (!adapter || original.refusal || !record.reference || !original.working)
        return live.finish();
      const secrets = new GivenSecrets();
      const turn: UsageTurn = { seq: store.usageTurn(session), at: clock.now() };
      const answers = new Map<string, string>();
      const report = (event: AdapterEvent) => {
        if (event.type === "usage") {
          const { totals: _totals, ...amount } = event;
          usage.record(record, turn, amount);
          return;
        }
        if (event.type === "turn-ended") return live.finish(event.outcome === "done");
        if (
          event.type === "exited" ||
          event.type === "request" ||
          event.type === "conversation-gone"
        )
          return live.finish();
        if (event.type === "text-appended") {
          const previous = answers.get(event.key);
          if (previous === undefined) return;
          answers.set(event.key, previous + event.text);
        } else if (event.type === "item-added" || event.type === "item-changed") {
          const parsed = itemContentSchema.safeParse(event.content);
          if (!parsed.success) return live.finish();
          if (parsed.data.kind === "thinking") return;
          if (parsed.data.kind !== "agent") return live.finish();
          const before =
            event.type === "item-changed" && event.appendText ? (answers.get(event.key) ?? "") : "";
          answers.set(event.key, before + parsed.data.text);
        } else return;
        const text = [...answers.values()].join("\n");
        if (text.length > maxQuickReplyLength) return live.finish();
        const clean = original.scrub.withheld(
          original.scrub.content(
            secrets.withheld(
              secrets.scrubContent({
                kind: "agent",
                author: adapter.name,
                model: null,
                text,
                streaming: true,
              }),
            ),
          ),
        );
        if (clean.kind !== "agent" || clean.text === live.reply.text) return;
        if (clean.text.length > maxQuickReplyLength) return live.finish();
        live.reply = { ...live.reply, text: clean.text };
        this.#publish(live.reply);
      };
      const prompt = [
        "You are a tool-free copy of the working agent's conversation. The following messages were already passed on to the working agent. Answer them together in at most three short sentences in the person's language, using only what is known. Never promise work. For a request, say it was passed on. If you don't know, say the working agent will answer.",
        "Current plan step, running tool and last words shown: " + JSON.stringify(progress()),
        ...questions.map((q) => q.text),
      ].join("\n\n");
      opening = true;
      try {
        agent = await openCopy(
          this.#options,
          original,
          adapter,
          emptyTools,
          { id: randomUUID(), agent: record.agent, reference: undefined, usageSoFar: undefined },
          secrets,
          1,
          current,
          report,
          controller.signal,
        );
        if (!current()) await agent?.close();
      } finally {
        opening = false;
        if (!current()) release();
      }
      if (!current()) return;
      if (!agent || !canReply()) return live.finish();
      await agent.startTurn(
        prompt,
        questions.flatMap((q) => q.files),
      );
    };
    this.#track(run().catch(() => live.finish()));
  }
}
