import { ScanSearch } from "lucide-react";
import {
  useCallback,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { activeRecording, isComposing, sessionDraft, stopRecording, useAttach } from "../composer";
import { markedPicture } from "../proofs";
import { useSource, type Session } from "../sessions";
import { IconButton } from "../ui/IconButton";
import { useBrowserMark } from "./marks";
import { BrowserMark, failed, type LivePage } from "./page-note";
import { MarkPage } from "./MarkPage";
import type { DesktopBrowser, View } from "./desktop";

const idle = () => () => {};
const empty = () => 0;
export function usePoint(
  session: Session,
  pane: DesktopBrowser["pane"],
  view?: View,
  page?: string,
) {
  const currentSource = useSource();
  const source = currentSource.forMachine?.(session.machine) ?? currentSource;
  const attach = useAttach(session);
  const enabled = !!(
    view?.pointing &&
    view.state === "loaded" &&
    pane?.picture &&
    pane.point &&
    attach
  );
  const size = view?.preview?.size;
  const { mark, save } = useBrowserMark(session.id, page);
  useSyncExternalStore(mark?.subscribe ?? idle, mark?.read ?? empty);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const pendingCapture = useRef<string | null>(null);
  const cancelCapture = useCallback(() => {
    pendingCapture.current = null;
  }, []);
  function close() {
    if (mark?.adding) return;
    cancelCapture();
    setBusy(false);
    setError(false);
    if (mark) stopRecording(mark.comment, "cancel");
    save(undefined);
  }
  const cancel = useEffectEvent((event: KeyboardEvent) => {
    if (
      event.key !== "Escape" ||
      event.isComposing ||
      event.keyCode === 229 ||
      (mark && isComposing(mark.comment))
    )
      return;
    event.preventDefault();
    event.stopImmediatePropagation();
    if (mark && activeRecording(mark.comment)) stopRecording(mark.comment, "cancel");
    else close();
  });
  const reset = useEffectEvent(() => {
    setBusy(false);
    setError(false);
    if (mark && !mark.marks.length && !mark.history.length && !mark.comment.read().text)
      save(undefined);
  });
  const identity = JSON.stringify([
    session.id,
    page,
    enabled,
    view?.machine,
    view?.session,
    view?.route,
    view?.view,
    view?.load,
    view?.address,
    size,
    view?.scheme,
  ]);
  useLayoutEffect(() => {
    reset();
    return cancelCapture;
  }, [identity, cancelCapture]);
  useLayoutEffect(() => {
    if (!mark && !busy) return;
    function escape(event: KeyboardEvent) {
      cancel(event);
    }
    window.addEventListener("keydown", escape, true);
    return () => {
      window.removeEventListener("keydown", escape, true);
      mark?.leave();
    };
  }, [identity, mark, busy]);
  if (!enabled && !mark) return {};
  async function start() {
    if (mark || busy) return close();
    if (!view || !pane?.picture) return;
    setError(false);
    setBusy(true);
    const token = crypto.randomUUID();
    pendingCapture.current = token;
    const send = pane.mark;
    const live: LivePage | undefined =
      view.liveMarks && send ? (command) => send(view, token, command) : undefined;
    const result = live ? await live({ kind: "start" }) : undefined;
    const frame = live ? result?.frame : await pane.picture(view);
    const current = pendingCapture.current === token;
    if (current) {
      pendingCapture.current = null;
      setBusy(false);
      setError(!frame);
    }
    if (!current || !frame) {
      if (live) void live({ kind: "stop" });
      return;
    }
    const next = new BrowserMark(view, frame, live, result?.viewport);
    if (!live) next.legacy = async ({ x, y }) => pane.point?.(view, x, y);
    if (!save(next)) next.leave();
  }
  async function add() {
    if (!mark || mark.adding || !attach || !mark.marks.length || !mark.comment.read().text.trim())
      return;
    mark.adding = true;
    mark.changed();
    try {
      await mark.settled();
      if (!mark.marks.length || (mark.live && !(await mark.update({ kind: "refresh" })))) return;
      const draft = sessionDraft(source, session.id);
      const number = draft.read().chips.reduce((next, { file }) => {
        const match = file.note && /^note-(\d+)\.jpg$/.exec(file.name);
        return match ? Math.max(next, Number(match[1]) + 1) : next;
      }, 1);
      const accepted = await attach(markedPicture(mark.picture, number), failed, mark.note());
      if (accepted) save(undefined);
      else mark.error = draft.read().failure ?? "The message box is busy. Try again.";
    } finally {
      mark.adding = false;
      mark.changed();
    }
  }
  return {
    size: mark ? mark.size : size,
    button: (
      <IconButton
        label="Point at something"
        icon={<ScanSearch />}
        pressed={!!mark || busy}
        onPressedChange={() => void start()}
      />
    ),
    error: error && (
      <p role="alert" className="text-error">
        {failed}
      </p>
    ),
    stage: mark && (
      <MarkPage
        key={page}
        mark={mark}
        session={session}
        canAdd={!!attach}
        close={close}
        add={add}
        changed={() => {
          if (!mark.marks.length) close();
          else mark.leave();
          setError(true);
        }}
      />
    ),
  };
}
