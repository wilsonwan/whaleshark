import { useEffect, useLayoutEffect, useSyncExternalStore, type RefObject } from "react";
import { setRestarting } from "../update";
import type { DesktopWindow } from "../desktop";
import { inFrontLayer } from "../ui/dialog-open";
import {
  finishOngoing,
  forgetOngoing,
  onDictationDisabled,
  startOngoing,
  type DictationSource,
} from "../dictation";
import { currentView, getHistory, showView } from "../history";
import { showSession, shownAs, type SessionSource, whilePaused } from "../sessions";
import {
  closeOverlaysTo,
  getOverlays,
  overlayOpen,
  setToolsWide,
  subscribeOverlays,
} from "../shell";
import { hasUnsavedRecording, newSessionKey, type Draft } from "./drafts";

/** The most the window waits for the last words before it closes. */
export const closingLimitMs = 5_000;

interface Started {
  draft: Draft;
  sessions: SessionSource;
  /** The session whose box the words go to, or `newSessionKey`. */
  session: string;
  dictation?: DictationSource;
  finish: () => void;
  /** Finishes, and sends nothing after that even if it was asked for. */
  keep: () => void;
  cancel: () => void;
}

interface Entry extends Started {
  title: string | undefined;
  over: boolean;
  /** Why the box can take no more, once that is so. */
  closed?: string;
  stops: (() => void)[];
}

/** A dictation whose box is not on the screen. */
export interface Away {
  draft: Draft;
  /** The title of its session, or undefined for a new session. */
  title: string | undefined;
  phase: "listening" | "recording" | "replaying" | "writing" | "sending" | "message";
  message?: string;
  /** What was written, when its box is gone and it can only be copied. */
  rescued?: string;
  /** Shows the box. Missing when it is gone. */
  back?: () => void;
  stop: () => void;
  dismiss: () => void;
}

interface Box {
  element: () => HTMLTextAreaElement | null;
  inView: boolean;
}

/** Keeps the place in the text where the next words go while no field shows it. */
export interface Caret {
  read: (field: HTMLTextAreaElement) => void;
  restore: (field: HTMLTextAreaElement) => void;
}

let entries: readonly Entry[] = [];
let away: Away | null = null;
let wanted: Draft | undefined;
const boxes = new Map<Draft, readonly Box[]>();
const composing = new WeakMap<Draft, (() => void)[]>();
const carets = new WeakMap<Draft, Caret>();
const openers = new WeakMap<Draft, () => void>();
const listeners = new Set<() => void>();

const goneText = "The session is gone. Its message was not sent.";

function editor(draft: Draft) {
  const mounted = boxes.get(draft);
  return (
    mounted?.findLast((box) => box.element() === document.activeElement) ??
    mounted?.findLast((box) => box.inView) ??
    mounted?.at(-1)
  );
}

/** Whether the box of the draft is on the screen, and not behind the settings. */
const boxShown = (draft: Draft) =>
  editor(draft)?.inView === true && getOverlays().settings === null;

/** Whether Escape is meant for the box, and not for something in front of it. */
export const boxInFront = (draft: Draft) => boxShown(draft) && !overlayOpen();

export function boxInFrontLayer(draft: Draft) {
  const field = boxField(draft);
  return !!field && inFrontLayer(field);
}

/** The draft that something is dictated or recorded into, in a box in front that `place` holds. */
export const draftInFrontIn = (place: Element): Draft | undefined =>
  entries.findLast(
    ({ draft, over }) => !over && boxInFront(draft) && place.contains(boxField(draft) ?? null),
  )?.draft;

function phaseOf({ draft }: Entry): Away["phase"] | undefined {
  const bar = draft.read().dictation;
  switch (bar?.kind) {
    case "listening":
      return bar.replay ? "replaying" : "listening";
    case "transcribing":
      return "writing";
    case "recording":
      return bar.sending ? "sending" : "recording";
    case "error":
      return "message";
    case undefined:
      return undefined;
  }
}

const closedBecause = ({ closed, draft }: Entry) =>
  closed ?? (draft.dropped ? goneText : undefined);

const rowOf = ({ session, sessions }: Entry) =>
  sessions.getState()?.sessions.find((row) => row.id === session);

function focusWanted() {
  const element = wanted && boxField(wanted);
  if (!element) return;
  wanted = undefined;
  element.scrollIntoView?.({ block: "nearest" });
  element.focus();
}

function goBack({ draft, session, sessions }: Entry) {
  openers.get(draft)?.();
  if (session === newSessionKey) showView({ kind: "new" });
  else showSession(sessions, session);
  const there =
    session === newSessionKey
      ? currentView(getHistory()).kind === "new"
      : shownAs(sessions, session) !== undefined;
  if (!there) return;
  setToolsWide(false);
  wanted = draft;
  if (overlayOpen()) closeOverlaysTo(() => boxField(draft) ?? null);
  focusWanted();
}

function describe(entry: Entry): Away | null {
  const { draft, over, session, title } = entry;
  if (boxShown(draft)) return null;
  const closed = closedBecause(entry);
  const { text, dictation: bar } = draft.read();
  const rescued = over && closed ? text.trim() : "";
  const phase = over && closed ? (rescued ? "message" : undefined) : phaseOf(entry);
  if (!phase) return null;
  const message = rescued ? closed : bar?.kind === "error" ? bar.message : undefined;
  const reachable = !closed && (session === newSessionKey || !!rowOf(entry));
  return {
    draft,
    title,
    phase,
    ...(message !== undefined && { message }),
    ...(rescued && { rescued }),
    ...(reachable && { back: () => goBack(entry) }),
    stop: entry.finish,
    dismiss: () => {
      drop(entry);
      if (!closed) draft.update({ dictation: undefined });
      publish();
    },
  };
}

const sameAway = (one: Away | null, other: Away | null) =>
  one === other ||
  (!!one &&
    !!other &&
    one.draft === other.draft &&
    one.title === other.title &&
    one.phase === other.phase &&
    one.message === other.message &&
    one.rescued === other.rescued &&
    !one.back === !other.back);

function drop(entry: Entry) {
  for (const stop of entry.stops.splice(0)) stop();
  entries = entries.filter((other) => other !== entry);
}

function publish() {
  for (const entry of entries) entry.title = rowOf(entry)?.title ?? entry.title;
  for (const entry of entries) if (entry.over && !describe(entry)) drop(entry);
  const latest = entries.at(-1);
  const shown = entries.findLast((entry) => (entry === latest || entry.over) && describe(entry));
  const next = shown ? describe(shown) : null;
  if (sameAway(away, next)) return;
  away = next;
  for (const listener of listeners) listener();
}

/**
 * Starts a dictation or recording into the box of a draft. It goes on while the box is away, and
 * is finished when its session is archived or goes. A pause of the project finishes what is for
 * its session, and drops a Send that waits for it.
 */
export function startInBox(started: Started) {
  const { draft, session, sessions, finish, dictation } = started;
  const ongoing = startOngoing({ finish, ...(dictation && { dictation }) });
  for (const other of entries) if (other.over && other.draft === draft) drop(other);
  const entry: Entry = { ...started, title: undefined, over: false, stops: [] };
  entries = [...entries, entry];
  entry.stops.push(
    onDictationDisabled(() => {
      if (!entry.over) started.cancel();
    }),
    draft.subscribe(publish),
    subscribeOverlays(publish),
    sessions.subscribe(({ removedSessions, sessions: changed }) => {
      const ended =
        removedSessions.includes(session) ||
        changed.some((row) => row.id === session && row.archivedAt !== null);
      if (ended && !entry.over) finish();
      publish();
    }),
  );
  if (draft.stopsWithPause)
    entry.stops.push(
      whilePaused(sessions, session, () => {
        if (!entry.over) started.keep();
      }),
    );
  return {
    ...ongoing,
    end: () => {
      entry.over = true;
      ongoing.end();
      publish();
    },
  };
}

/**
 * Finishes the dictation into a box that can take no more, and keeps its words to be copied.
 * Returns false when nothing is dictated into it.
 */
export function closeBox(draft: Draft, because: string): boolean {
  const entry = entries.find((item) => item.draft === draft && !item.over);
  if (!entry) return false;
  entry.closed = because;
  entry.finish();
  publish();
  return true;
}

/** Puts the focus into the box of a draft, while it is drawn. */
export const boxField = (draft: Draft) => editor(draft)?.element();

export const focusBox = (draft: Draft) => boxField(draft)?.focus();

export function keepCaret(draft: Draft, caret: Caret) {
  carets.set(draft, caret);
  return () => {
    if (carets.get(draft) === caret) carets.delete(draft);
  };
}

export const isComposing = (draft: Draft) => composing.has(draft);

export function afterComposition(draft: Draft, write: () => void) {
  const waiting = composing.get(draft);
  if (waiting) waiting.push(write);
  else write();
}

/** Tells whether the box is on the screen while it is mounted. `open` brings back what it is in. */
export function useBox(
  draft: Draft,
  field: RefObject<HTMLTextAreaElement | null>,
  open?: () => void,
) {
  useLayoutEffect(() => {
    if (open) openers.set(draft, open);
  }, [draft, open]);
  useLayoutEffect(() => {
    const box: Box = { element: () => field.current, inView: true };
    boxes.set(draft, [...(boxes.get(draft) ?? []), box]);
    const element = field.current;
    if (element) carets.get(draft)?.restore(element);
    if (wanted === draft && !overlayOpen()) focusWanted();
    publish();
    let composition: (() => void)[] | undefined;
    const start = () => {
      composition = composing.get(draft) ?? [];
      composing.set(draft, composition);
    };
    const end = () => {
      if (!composition || composing.get(draft) !== composition) return;
      const waiting = composition;
      composition = undefined;
      composing.delete(draft);
      waiting.forEach((write) => write());
    };
    const committed = () => queueMicrotask(end);
    element?.addEventListener("compositionstart", start);
    element?.addEventListener("compositionend", committed);
    const observer =
      element && typeof IntersectionObserver === "function"
        ? new IntersectionObserver((seen) => {
            box.inView = seen.at(-1)!.isIntersecting;
            publish();
          })
        : undefined;
    if (element) observer?.observe(element);
    return () => {
      element?.removeEventListener("compositionstart", start);
      element?.removeEventListener("compositionend", committed);
      end();
      if (element && editor(draft) === box) carets.get(draft)?.read(element);
      observer?.disconnect();
      const remaining = boxes.get(draft)?.filter((current) => current !== box);
      if (remaining?.length) boxes.set(draft, remaining);
      else boxes.delete(draft);
      publish();
    };
  }, [draft, field]);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const useAway = () =>
  useSyncExternalStore(
    subscribe,
    () => away,
    () => away,
  );

const recordingAtRisk = () =>
  entries.some((entry) => !entry.dictation && !entry.over) || hasUnsavedRecording();

/** A second close can skip waiting for words. Discarding unsaved audio requires confirmation. */
export function useFinishBeforeClosing(
  window: DesktopWindow | undefined,
  canRestart?: RefObject<(() => boolean) | null>,
) {
  useEffect(() => {
    let waiting = false;
    let closing = false;
    async function canClose(finished: Promise<void> | undefined) {
      waiting = true;
      const limit = new Promise<void>((resolve) => setTimeout(resolve, closingLimitMs));
      await Promise.race([finished, limit]);
      waiting = false;
      return !recordingAtRisk() || globalThis.confirm("The recording is not saved. Close anyway?");
    }
    const off = window?.onBeforeRestart?.(async (starting) => {
      if (!starting) {
        setRestarting(false);
        closing = false;
        return false;
      }
      if (waiting || closing || canRestart?.current?.() === false) return false;
      setRestarting(true);
      closing = await canClose(finishOngoing());
      if (!closing) setRestarting(false);
      return closing;
    });
    const hold = (event: BeforeUnloadEvent) => {
      if (closing) return;
      if (waiting) {
        if (recordingAtRisk()) event.preventDefault();
        return;
      }
      const finished = finishOngoing();
      if (!finished && !recordingAtRisk()) return;
      event.preventDefault();
      if (!window) return;
      void canClose(finished).then((allowed) => {
        if (!allowed) {
          window.cancelClose?.();
          return;
        }
        closing = true;
        setTimeout(() => window.close());
      });
    };
    globalThis.addEventListener("beforeunload", hold);
    return () => {
      off?.();
      setRestarting(false);
      globalThis.removeEventListener("beforeunload", hold);
    };
  }, [window, canRestart]);
}

/** Finishes everything and forgets it, as when the app goes away. */
export function forgetBoxes() {
  forgetOngoing();
  for (const entry of entries) drop(entry);
  wanted = undefined;
  publish();
}
