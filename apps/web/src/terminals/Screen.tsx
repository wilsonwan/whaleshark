import { createPortal } from "react-dom";
import { FitAddon } from "@xterm/addon-fit";
import { Terminal } from "@xterm/xterm";
import "@xterm/xterm/css/xterm.css";
import { useEffectEvent, useLayoutEffect, useRef, useState } from "react";
import {
  fileNamesFeature,
  maxTerminalCols,
  maxTerminalRows,
  minTerminalCols,
  minTerminalRows,
  type Terminal as TerminalRecord,
} from "@whaleshark/protocol";
import { matchesShortcut } from "../commands/shortcuts";
import { plainText } from "../git/paths";
import { clamp } from "../ui/size";
import type { Excerpt } from "../composer";
import {
  folderOwner,
  useConnection,
  useSourceState,
  type Session,
  type Failure,
} from "../sessions";
import { useDesktop } from "../connection";
import { useOpenAddress } from "../browser";
import { useFiles, openFile } from "../files";
import { openPage } from "../help";
import { Revealed } from "../ui/Revealed";
import { hiddenLinks, localPage, printedLinks, type LinkActions } from "./links";
import { terminalTheme, useAppearance, useShowsDark } from "../theme";
import { Button } from "../ui/Button";
import { Menu, MenuItem } from "../ui/Menu";
import { useTerminals } from "./context";
import { fitsPaste, tooMuchPaste } from "./input";
import { sameTerminal, type TerminalList } from "./list";
import { LinesBar, type LinesPlace } from "./LinesBar";
import { output } from "./output";
import type { Size, TerminalPort } from "./source";

export function dimensions({ cols, rows }: Size) {
  return {
    cols: clamp(cols, minTerminalCols, maxTerminalCols),
    rows: clamp(rows, minTerminalRows, maxTerminalRows),
  };
}

function appearance(element: HTMLElement) {
  const style = getComputedStyle(element);
  const mark = element.parentElement!.querySelector<HTMLElement>("[data-cursor]")!;
  return {
    fontFamily: style.fontFamily,
    fontSize: parseFloat(style.fontSize) || 13,
    theme: {
      ...terminalTheme(),
      background: style.backgroundColor,
      foreground: style.color,
      cursor: getComputedStyle(mark).color,
      selectionBackground: getComputedStyle(mark).backgroundColor,
    },
  };
}

function limitReports({ parser }: Terminal) {
  for (const color of [4, 10, 11, 12])
    parser.registerOscHandler(color, (data) => data.includes("?"));
  parser.registerCsiHandler({ intermediates: "$", final: "p" }, () => true);
  parser.registerCsiHandler({ prefix: "?", intermediates: "$", final: "p" }, () => true);
  parser.registerDcsHandler({ intermediates: "$", final: "q" }, () => true);
}

function connect(
  element: HTMLElement,
  port: TerminalPort,
  record: TerminalRecord,
  list: TerminalList,
  progress: (message: string | null) => void,
  selected: (place: LinesPlace | null) => void,
  links: LinkActions & { lifetime: AbortController; request(url: string): void },
) {
  let current = record;
  let terminal: Terminal | undefined;
  let fit: FitAddon;
  let last: Size | undefined;
  let force = false;
  let resizing = false;
  let pendingResize = false;
  let frame: number | undefined;
  let stopped = false;
  let disposed = false;
  let ready = false;
  let pressed = false;
  let placing: number | undefined;
  function latest() {
    const selected = list.state.selected;
    return selected && selected !== record && sameTerminal(selected, record) ? selected : current;
  }
  const running = () => !stopped && ready && current.state === "running";
  function report(failure: Failure) {
    if (!stopped) list.report(failure);
  }
  function measure() {
    frame = undefined;
    const proposed = fit?.proposeDimensions();
    if (
      !running() ||
      !proposed ||
      !Number.isFinite(proposed.cols) ||
      !Number.isFinite(proposed.rows)
    )
      return;
    const size = dimensions(proposed);
    if (!force && last?.cols === size.cols && last.rows === size.rows) return;
    force = false;
    last = size;
    const before = current;
    const drawing = terminal;
    terminal?.resize(size.cols, size.rows);
    resizing = true;
    void port.resize(record.id, size).then((result) => {
      resizing = false;
      if (pendingResize) {
        pendingResize = false;
        schedule();
      }
      if (drawing !== terminal) return;
      if (!result.ok) report(result.failure);
      else if (running() && before === current)
        terminal?.resize(result.value.terminal.cols, result.value.terminal.rows);
    });
  }
  function schedule(focused = false) {
    force ||= focused;
    if (!running()) return;
    if (resizing) pendingResize = true;
    else if (frame === undefined) frame = requestAnimationFrame(measure);
  }
  function paste(text: string) {
    if (!running()) return;
    if (!fitsPaste(text)) return report({ message: tooMuchPaste });
    if (text) terminal?.paste(text);
  }
  const placeOf = (screen: Terminal): LinesPlace | null => {
    const range = screen.getSelectionPosition();
    if (pressed || !range || !screen.getSelection().trim()) return null;
    const row = screen.element!.clientHeight / screen.rows;
    const first = screen.buffer.active.viewportY;
    return { top: (range.start.y - first) * row, bottom: (range.end.y - first + 1) * row };
  };
  function place() {
    placing ??= requestAnimationFrame(() => {
      placing = undefined;
      if (terminal) selected(placeOf(terminal));
    });
  }
  function press(event: PointerEvent) {
    pressed = event.button === 0;
    place();
  }
  function release() {
    if (!pressed) return;
    pressed = false;
    place();
  }
  function lines() {
    const rows = (terminal?.getSelection() ?? "").split(/\r?\n/).map((row) => row.trimEnd());
    return rows.join("\n").replace(/^\n+|\n+$/g, "");
  }
  async function clipboard(copy: boolean) {
    const screen = terminal;
    if (!screen) return;
    try {
      if (copy) {
        if (screen.hasSelection()) await navigator.clipboard.writeText(screen.getSelection());
      } else if (running()) {
        const text = await navigator.clipboard.readText();
        if (screen === terminal) paste(text);
      }
    } catch {
      if (screen === terminal) report({ message: "Could not access the clipboard." });
    }
  }
  function native(event: ClipboardEvent) {
    event.preventDefault();
    event.stopPropagation();
    if (event.clipboardData) paste(event.clipboardData.getData("text/plain"));
  }
  function reset(size: Size) {
    const focused = terminal && document.activeElement === terminal.textarea;
    last ??= { cols: size.cols, rows: size.rows };
    ready = false;
    selected(null);
    progress(null);
    terminal?.dispose();
    const screen = new Terminal({
      cols: size.cols,
      rows: size.rows,
      scrollback: 1000,
      minimumContrastRatio: 4.5,
      disableStdin: true,
      linkHandler: hiddenLinks(links),
      windowOptions: { getIconTitle: false, getWinTitle: false },
      ...appearance(element),
    });
    links.leave();
    for (const provider of printedLinks(screen, links)) screen.registerLinkProvider(provider);
    limitReports(screen);
    terminal = screen;
    fit = new FitAddon();
    screen.loadAddon(fit);
    screen.open(element);
    const input = screen.textarea!;
    input.dataset.terminalInput = "";
    input.setAttribute("aria-label", label(current));
    screen.onSelectionChange(place);
    screen.onScroll(() => {
      links.leave();
      if (screen.hasSelection()) place();
    });
    screen.onData((text) => {
      if (running() && screen === terminal) list.input(record, text);
    });
    screen.attachCustomKeyEventHandler((event) => {
      if (event.defaultPrevented) return false;
      const copy = matchesShortcut(event, "Ctrl+Shift+C");
      if (
        !copy &&
        !matchesShortcut(event, "Ctrl+Shift+V") &&
        !matchesShortcut(event, "Shift+Insert")
      )
        return true;
      event.preventDefault();
      if (event.type === "keydown" && !event.repeat) void clipboard(copy);
      return false;
    });
    if (focused) screen.focus();
    input.addEventListener("focus", () => schedule(true));
  }
  function sync(next: TerminalRecord) {
    const resized = current.cols !== next.cols || current.rows !== next.rows;
    current = next;
    if (!terminal || stopped) return;
    terminal.textarea?.setAttribute("aria-label", label(current));
    terminal.options.disableStdin = !running();
    if (ready && resized) terminal.resize(next.cols, next.rows);
  }
  const stream = output(
    {
      reset,
      write: (bytes, done) => terminal!.write(bytes, done),
      ready() {
        ready = true;
        progress("");
        current = latest();
        if (terminal!.cols !== current.cols || terminal!.rows !== current.rows)
          terminal!.resize(current.cols, current.rows);
        sync(current);
        schedule();
      },
      fail: (message) => fail({ message }),
    },
    latest,
  );
  function fail(error: Failure) {
    if (stopped) return;
    progress(error.message);
    stop();
    terminal?.dispose();
    terminal = undefined;
    if (error.code === "not_found" || error.code === "terminal_exited") void list.refresh();
  }
  const resize = new ResizeObserver(() => schedule());
  resize.observe(element);
  element.addEventListener("paste", native, true);
  element.addEventListener("pointerdown", press, true);
  document.addEventListener("pointerup", release);
  document.addEventListener("pointercancel", release);
  let attached = false;
  const attachment = port.attach(
    record.id,
    (frame) => stream.receive(frame),
    (url) => {
      const shown = list.state.selected;
      if (
        !stopped &&
        attached &&
        shown &&
        sameTerminal(shown, record) &&
        shown.startedBy === "user" &&
        shown.state === "running" &&
        list.state.port === port
      )
        links.request(url);
    },
  );
  void attachment.reply.then((result) => {
    if (stopped) return;
    if (!result.ok) return fail(result.failure);
    const { terminal: t } = result.value;
    if (!sameTerminal(t, record))
      return fail({ message: "The server returned a different terminal." });
    if (current === record) current = t;
    attached = true;
    stream.begin(result.value);
  });
  function stop() {
    if (stopped) return;
    stopped = true;
    links.lifetime.abort();
    links.leave();
    stream.stop();
    resize.disconnect();
    element.removeEventListener("paste", native, true);
    if (terminal) terminal.options.disableStdin = true;
    if (frame !== undefined) cancelAnimationFrame(frame);
    void attachment.detach().then((result) => {
      if (!result.ok && !disposed && list.state.port === port) list.report(result.failure);
    });
  }
  return {
    sync,
    columns: () => terminal?.cols,
    focus: () => terminal?.focus(),
    stop,
    clipboard,
    selectAll: () => terminal?.selectAll(),
    lines,
    unselect: () => terminal?.clearSelection(),
    theme() {
      if (terminal && !disposed) {
        terminal.options = appearance(element);
        schedule();
      }
    },
    dispose() {
      disposed = true;
      stop();
      if (placing !== undefined) cancelAnimationFrame(placing);
      element.removeEventListener("pointerdown", press, true);
      document.removeEventListener("pointerup", release);
      document.removeEventListener("pointercancel", release);
      terminal?.dispose();
      terminal = undefined;
    },
  };
}
const label = (record: TerminalRecord) =>
  plainText(record.name + (record.title ? ", " + record.title : ""));

interface Hint {
  x: number;
  y: number;
  right: number;
  address?: string;
  blocked?: boolean;
  mac: boolean;
}

function LinkHint({ hint }: { hint: Hint }) {
  const element = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const box = element.current!;
    const beside = hint.right + box.offsetWidth + 20 < innerWidth;
    const left = beside ? hint.right + 12 : hint.x - box.offsetWidth / 2;
    const above = hint.y - box.offsetHeight - 16;
    const top = beside ? hint.y - box.offsetHeight / 2 : above < 8 ? hint.y + 18 : above;
    box.style.left = clamp(left, 8, innerWidth - box.offsetWidth - 8) + "px";
    box.style.top = clamp(top, 8, innerHeight - box.offsetHeight - 8) + "px";
  }, [hint]);
  return createPortal(
    <div
      ref={element}
      role="tooltip"
      className="floating-layer pointer-events-none fixed z-50 max-h-[50vh] max-w-80 overflow-hidden rounded-row px-2.5 py-1.5 text-small wrap-anywhere"
    >
      {hint.address && (
        <div>
          <Revealed text={hint.address} controls />
        </div>
      )}
      {!hint.blocked && (hint.mac ? "Command+click to open" : "Ctrl+click to open")}
    </div>,
    document.body,
  );
}

export default function Screen({
  session,
  list,
  record,
  port,
  menu,
  ask,
}: {
  session: Session;
  ask: ((excerpt: Excerpt) => void) | null;
  menu: HTMLDivElement | null;
  list: TerminalList;
  record: TerminalRecord;
  port?: TerminalPort;
}) {
  const context = useTerminals();
  const element = useRef<HTMLDivElement>(null);
  const connection = useRef<ReturnType<typeof connect> | null>(null);
  const [selected, setSelected] = useState<LinesPlace | null>(null);
  const [attempt, retry] = useState(0);
  const [message, progress] = useState<string | null>(null);
  const theme = useAppearance();
  const dark = useShowsDark();
  useLayoutEffect(() => () => connection.current?.dispose(), []);
  const [hint, setHint] = useState<Hint>();
  const platform = useDesktop().platform;
  const mac = platform ? platform === "macos" : /Mac/.test(navigator.platform);
  const browse = useOpenAddress(session);
  const status = useConnection();
  const source = useSourceState();
  const branch = folderOwner(session, source?.sessions).worktree?.branch;
  const { store } = useFiles(session.id, branch);
  const canLocate =
    status.source === "sample" ||
    (status.state.state === "connected" && status.state.features.includes(fileNamesFeature));
  const [request, setRequest] = useState<{ url: string; reason: string; external?: boolean }>();
  async function copyRequestedAddress() {
    if (!request) return;
    try {
      await navigator.clipboard.writeText(request.url);
    } catch {
      setRequest((current) =>
        current === request
          ? { ...request, reason: "Could not copy. Select the address to copy it." }
          : current,
      );
    }
  }
  const forward = source?.settings?.allowPortForwardStreams !== false;
  const requested = useEffectEvent(async (url: string, signal: AbortSignal) => {
    const address = new URL(url);
    if (!localPage(address)) {
      const host = address.hostname.replace(/\.$/, "");
      if (
        /^127\.\d+\.\d+\.\d+$/.test(host) ||
        host.endsWith(".localhost") ||
        /^\[::ffff:7f[\da-f]{2}:/.test(host)
      ) {
        setRequest({ url, reason: "This device cannot open the session’s page." });
      } else setRequest({ url, reason: "This website opens in your own browser.", external: true });
      return;
    }
    if (!forward || !browse) {
      setRequest({
        url,
        reason: !forward
          ? "Port forwarding is off."
          : "This device cannot open the session’s page.",
      });
      return;
    }
    setRequest(undefined);
    const opened = await browse(address, signal, true).catch(() => false);
    if (opened === true || signal.aborted) return;
    setRequest({
      url,
      reason:
        opened === "limit_reached"
          ? "Four Browser pages are already open. Close one and try again."
          : "Could not open a personal page. Check port forwarding and whether your page is shared.",
    });
  });
  const openTerminal = useEffectEvent((port: TerminalPort) => {
    const lifetime = new AbortController();
    return connect(element.current!, port, record, list, progress, setSelected, {
      lifetime,
      mac,
      hint(event, range, address, blocked) {
        const cols = connection.current?.columns();
        const rect = element.current?.getBoundingClientRect();
        if (!cols || !rect || lifetime.signal.aborted) return;
        const right =
          range.start.y === range.end.y
            ? rect.left + (rect.width * range.end.x) / cols
            : rect.right;
        setHint({ x: event.clientX, y: event.clientY, right, address, blocked, mac });
      },
      leave: () => setHint(undefined),
      request: (url) => void requested(url, lifetime.signal),
      external: openPage,
      local:
        browse &&
        ((url) => {
          void browse(url, lifetime.signal).then((ok) => {
            if (!ok && !lifetime.signal.aborted)
              list.report({ message: "Could not open the page." });
          });
        }),
      locate: canLocate
        ? async (names) => {
            const reply = await store.source.locate(session.id, names);
            return reply.ok ? reply.value : [];
          }
        : undefined,
      file: openFile,
    });
  });
  useLayoutEffect(() => {
    setRequest(undefined);
    if (!port) return;
    connection.current?.dispose();
    progress(null);
    const active = openTerminal(port);
    connection.current = active;
    return active.stop;
  }, [port, attempt, list, context]);
  const { starting, startFailure, choseWhileStarting } = list.state;
  const keepsFocusAway = !!startFailure && !choseWhileStarting;
  useLayoutEffect(() => {
    if (!port || starting || message === null) return;
    const focus = context.focus;
    context.focus = undefined;
    if (!message && !keepsFocusAway && focus?.()) connection.current?.focus();
  }, [port, starting, message, context, keepsFocusAway]);
  useLayoutEffect(() => connection.current?.sync(record), [record]);
  useLayoutEffect(() => connection.current?.theme(), [theme, dark]);
  return (
    <>
      {hint && <LinkHint hint={hint} />}
      {request && (
        <div
          role="status"
          className="flex max-h-32 flex-wrap items-center gap-2 overflow-auto px-2 text-small"
        >
          <span>{request.reason}</span>
          <span className="select-text wrap-anywhere">
            <Revealed text={request.url} controls />
          </span>
          {request.external && (
            <Button onClick={() => openPage(request.url)}>Open in browser</Button>
          )}
          <Button onClick={() => void copyRequestedAddress()}>Copy address</Button>
          <Button variant="quiet" onClick={() => setRequest(undefined)}>
            Dismiss
          </Button>
        </div>
      )}
      {port && message === null ? <p role="status">Attaching…</p> : null}
      {port && message ? (
        <p role="alert">
          {plainText(message)} <Button onClick={() => retry((n) => n + 1)}>Try again</Button>
        </p>
      ) : null}
      <div className="relative mx-2 mt-1 mb-2 min-h-0 flex-1 overflow-auto">
        <div data-cursor="" className="bg-accent-soft text-accent" />
        <div
          ref={element}
          data-terminal=""
          className="h-full w-full bg-sheet font-code text-code text-primary"
        />
        {selected ? (
          <LinesBar
            place={selected}
            copy={async () => {
              await navigator.clipboard.writeText(connection.current?.lines() ?? "");
              connection.current?.unselect();
            }}
            ask={
              ask &&
              (() => {
                const text = connection.current?.lines();
                if (!text) return;
                ask({ kind: "terminal", source: plainText(record.name), text });
                connection.current?.unselect();
              })
            }
          />
        ) : null}
        {menu
          ? createPortal(
              <Menu
                align="end"
                trigger={
                  <Button aria-label="Terminal actions">
                    <span className="@max-[26rem]:hidden">Terminal actions</span>
                    <span className="hidden @max-[26rem]:inline">Actions</span>
                  </Button>
                }
              >
                <MenuItem
                  disabled={!selected}
                  onClick={() => void connection.current?.clipboard(true)}
                >
                  Copy
                </MenuItem>
                <MenuItem
                  disabled={!port || message !== "" || record.state !== "running"}
                  onClick={() => void connection.current?.clipboard(false)}
                >
                  Paste
                </MenuItem>
                <MenuItem onClick={() => connection.current?.selectAll()}>Select all</MenuItem>
              </Menu>,
              menu,
            )
          : null}
      </div>
    </>
  );
}
