import { ArrowLeft, ArrowRight, RotateCw, X, PanelTopOpen } from "lucide-react";
import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { commandBindings, nativeCommand } from "../commands/native";
import { matchesShortcut, parseShortcut, shortcutCode } from "../commands/shortcuts";
import { placeNative } from "../shell/place-native";
import { overlayOpen } from "../shell/overlays";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { messages, type DesktopBrowser, type View, type Target } from "./desktop";

const controls = ["back", "forward", "reload", "reload", "address"] as const;
const keys = ["Alt+Left", "Alt+Right", "F5", "Ctrl+R", "Ctrl+L"];
function bindings() {
  return [
    ...keys.map((key) => {
      const combo = parseShortcut(key);
      return { ...combo, code: shortcutCode(combo.key), release: key === "Ctrl+L" };
    }),
    ...commandBindings(),
  ];
}

export function Pane({
  browser,
  target,
  problem,
  connection,
  sample,
  children,
}: {
  browser: DesktopBrowser;
  target: Target;
  problem: string | null;
  connection: number | null;
  sample: boolean;
  children?: ReactNode;
}) {
  const { machine, session, route } = target;
  const pane = browser.pane;
  const input = useRef<HTMLInputElement>(null);
  const body = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<View>();
  const [edit, setEdit] = useState<string>();
  const [invalid, setInvalid] = useState(false);
  const attempt = useRef(0);
  const active = view && ["loading", "loaded", "blocked"].includes(view.state) ? view : undefined;
  const ready = !!active?.address && active.state !== "loading" && !problem;
  const address = view?.address ?? "";
  function focus() {
    input.current?.focus();
    input.current?.select();
  }
  function run(index: number, v?: View) {
    const action = controls[index];
    if (action === "address") focus();
    else if (action && v && v.state !== "loading") pane?.control(v, action);
  }
  useLayoutEffect(() => {
    if (!pane) return;
    const registered = bindings();
    const off = pane.watch({ machine, session, route }, registered, (event) => {
      if (event.shortcut === undefined) {
        setView(event);
        setInvalid(false);
        return;
      }
      if (overlayOpen()) return;
      if (event.shortcut === "escape") focus();
      else if (event.shortcut < controls.length) run(event.shortcut, event);
      else {
        const combo = registered[event.shortcut];
        if (combo) nativeCommand(combo);
      }
    });
    return () => {
      attempt.current++;
      off();
    };
  }, [machine, session, route, pane]);
  const viewId = active?.view,
    load = active?.load;
  useLayoutEffect(() => {
    if (!pane || !body.current || !active || !ready) return;
    return placeNative(body.current, (rect) => pane.place(active, rect));
  }, [pane, viewId, load, ready]);
  async function submit() {
    if (!connection || !pane || problem) return;
    const n = ++attempt.current;
    const ok = await pane.load(target, connection, edit ?? address);
    if (n !== attempt.current) return;
    setInvalid(!ok);
    if (ok) setEdit(undefined);
  }
  const status = problem
    ? !connection
      ? messages.offline
      : null
    : sample
      ? "Sample browser. No navigation or network access."
      : !pane
        ? messages.unavailable
        : view?.state === "offline"
          ? messages.empty
          : messages[view?.state ?? "empty"];
  return (
    <div
      data-browser-pane=""
      className="flex min-h-0 flex-1 flex-col bg-canvas"
      onKeyDown={(event) => {
        if (event.key === "Escape" && event.target === input.current) {
          event.preventDefault();
          setEdit(undefined);
          setInvalid(false);
          return;
        }
        const index = keys.findIndex((key) => matchesShortcut(event, key));
        if (index < 0 || overlayOpen() || !event.currentTarget.contains(event.target as Node))
          return;
        event.preventDefault();
        if (!event.repeat) run(index, active);
      }}
    >
      <div className="shrink-0 border-b border-line px-2 pb-2">
        <div className="flex items-center gap-1">
          <IconButton
            label="Back"
            icon={<ArrowLeft />}
            disabled={!ready || !view?.back}
            onClick={() => run(0, view)}
          />
          <IconButton
            label="Forward"
            icon={<ArrowRight />}
            disabled={!ready || !view?.forward}
            onClick={() => run(1, view)}
          />
          <IconButton
            label="Reload"
            icon={<RotateCw />}
            disabled={!ready}
            onClick={() => run(2, view)}
          />
          <form
            className="min-w-0 flex-1"
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <Input
              ref={input}
              mono
              aria-label="Browser address"
              placeholder={machine === "local" ? "Loopback port or URL" : "Forwarded port or URL"}
              disabled={!pane || !!problem || !connection}
              value={edit ?? address}
              aria-invalid={invalid}
              onChange={(e) => {
                attempt.current++;
                setEdit(e.target.value);
                setInvalid(false);
              }}
            />
          </form>
          <IconButton
            label="Focus browser"
            icon={<PanelTopOpen />}
            disabled={!ready}
            onClick={() => active && pane?.control(active, "focus")}
          />
          <IconButton
            label="Close browser"
            icon={<X />}
            disabled={!active}
            onClick={() => {
              if (active) pane?.control(active, "dismiss");
              setEdit(undefined);
            }}
          />
        </div>
        {address && (
          <div
            aria-label="Current address"
            className="overflow-x-auto whitespace-nowrap font-code text-small"
          >
            <Revealed controls text={address} />
          </div>
        )}
        {view?.title && (
          <div className="truncate text-muted">
            <Revealed controls text={view.title} />
          </div>
        )}
        {status && (
          <p role="status" className="text-muted">
            {status}
          </p>
        )}
        {invalid && (
          <p role="alert" className="text-error">
            {messages.blocked}
          </p>
        )}
      </div>
      {children &&
        (active && machine !== "local" ? (
          <details className="max-h-1/2 overflow-auto">
            <summary className="cursor-pointer px-3">Forwarded ports</summary>
            {children}
          </details>
        ) : (
          children
        ))}
      <div ref={body} className="min-h-0 flex-1" />
    </div>
  );
}
