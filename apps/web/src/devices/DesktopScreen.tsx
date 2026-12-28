import { useCallback, useContext, useEffect, useRef, useState } from "react";
import {
  desktopControlFeature,
  desktopPasteFeature,
  maxDataBytes,
  type Device,
} from "@whaleshark/protocol";
import { ClipboardPaste, Copy, Keyboard } from "lucide-react";
import { handleShortcut } from "../commands";
import { hasFeature, useConnection } from "../sessions";
import { cx } from "../ui/classes";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { OwnWindowBody } from "../ui/own-window-body";
import { usePageVisible } from "../ui/usePageVisible";
import { listenToDesktop } from "./desktop-input";
import { followSize } from "./shown-size";
import { showScreen } from "./screen";
import type { DevicePort, ShownScreen } from "./source";

export function DesktopScreen({ port, device }: { port: DevicePort; device: Device }) {
  const visible = usePageVisible();
  const [attempt, retry] = useState(0);
  if (device.isAsleep)
    return (
      <p role="status" className="m-auto p-4 text-center">
        The computer is asleep. Wake it to continue.
      </p>
    );
  return visible ? (
    <Display key={attempt} port={port} device={device} retry={() => retry(attempt + 1)} />
  ) : null;
}

function Display({ port, device, retry }: { port: DevicePort; device: Device; retry: () => void }) {
  const own = useContext(OwnWindowBody)?.ownerDocument.defaultView ?? window;
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const pending = useRef<(() => void)[] | null>(null);
  const send = useCallback((action: () => void) => {
    if (pending.current) pending.current.push(action);
    else action();
  }, []);
  const toggle = useRef<HTMLButtonElement>(null);
  const connection = useConnection();
  const canTake = hasFeature(connection, desktopControlFeature);
  const canPaste = hasFeature(connection, desktopPasteFeature);
  const { id, name } = device;
  const [size, setSize] = useState({ width: 1920, height: 1080 });
  const [density, setDensity] = useState(1);
  const [native, setNative] = useState(false);
  const [live, setLive] = useState<ShownScreen>();
  const [owner, setOwner] = useState<ShownScreen>();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [failure, setFailure] = useState("");
  const controlling = canTake && !!live && owner === live;
  useEffect(() => {
    const measure = () => setDensity(own.devicePixelRatio || 1);
    measure();
    own.addEventListener("resize", measure);
    const shown = showScreen(port, id, canvas.current!, {
      size: (width, height) => setSize({ width, height }),
      drawn: (_, screen) => setLive(screen),
      restarting: () => setLive(undefined),
      ended: (reason, message) => {
        setLive(undefined);
        setFailure(
          reason === "gone"
            ? "The desktop stopped."
            : (message ?? "The desktop picture was interrupted."),
        );
      },
    });
    const following = followSize(own, canvas.current!, (width, height) =>
      shown.showAt(width, height),
    );
    return () => {
      own.removeEventListener("resize", measure);
      following();
      shown.close();
    };
  }, [port, id, own]);
  useEffect(() => {
    if (!controlling) return;
    const stop = listenToDesktop(
      canvas.current!,
      field.current!,
      (input) => send(() => live.act(input)),
      () => toggle.current?.focus(),
    );
    const shortcut = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      handleShortcut(event);
      if (event.defaultPrevented) window.focus();
    };
    if (own !== window) own.addEventListener("keydown", shortcut);
    return () => {
      own.removeEventListener("keydown", shortcut);
      pending.current = null;
      stop();
      port.giveBack(id);
    };
  }, [controlling, live, port, id, own, send]);
  const take = async () => {
    if (!live) return;
    setNotice("");
    if (controlling) {
      setOwner(undefined);
      return;
    }

    setBusy(true);
    const result = await live.control("take");
    setBusy(false);
    if (!result.ok) {
      setNotice(result.failure.message);
      return;
    }
    setOwner(live);
  };
  const paste = async (text: string) => {
    const input = field.current;
    if (!controlling || !input) return;
    setNotice("");
    if (!text) return setNotice("No text to paste.");
    if (!canPaste) return setNotice("Update the server to paste on the desktop.");
    if (text.length > maxDataBytes) return setNotice("Too much text to paste.");
    const result = await live.control({ paste: text });
    if (input === field.current)
      setNotice(result.ok ? "Pasted on the desktop" : result.failure.message);
  };
  const clipboard = async (copy: boolean) => {
    const input = field.current;
    if (!controlling || !input) return;
    try {
      const local = own.navigator.clipboard;
      if (copy) {
        const result = await live.control("copy");
        if (!result.ok) return setNotice(result.failure.message);
        if (!result.value.text) return setNotice("No text on the desktop clipboard.");
        if (input !== field.current) return;
        await local.writeText(result.value.text);
        setNotice("Copied from the desktop");
      } else {
        const queued: (() => void)[] = [];
        pending.current = queued;
        try {
          const text = await local.readText();
          if (input === field.current) void paste(text);
        } finally {
          if (pending.current === queued) {
            pending.current = null;
            for (const action of queued) send(action);
          }
        }
        return;
      }
      field.current?.focus({ preventScroll: true });
    } catch {
      setNotice("Cannot access your clipboard. Check clipboard permissions.");
    }
  };
  const status = controlling
    ? "You have control. Agent actions wait. The agent can still look."
    : device.use?.person
      ? "Watching · Another window has control"
      : "Watching · The agent has control";
  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      {!failure && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 px-4 py-2 text-small">
          <p role="status" className="flex-1 basis-40 text-muted">
            {status}
          </p>
          <Button
            size="small"
            aria-label={native ? "Fit desktop to pane" : "Show desktop at 100%"}
            onClick={() => setNative(!native)}
          >
            {native ? "Fit" : "100%"}
          </Button>
          {canTake && (
            <Button
              ref={toggle}
              variant="primary"
              size="small"
              disabled={!live || busy}
              onClick={() => void take()}
            >
              {controlling ? "Give back" : "Take over"}
            </Button>
          )}
        </div>
      )}
      {failure ? (
        <div role="status" className="m-auto space-y-3 p-4 text-center">
          <p>{failure}</p>
          <Button onClick={retry}>Try again</Button>
        </div>
      ) : null}
      <div
        className={cx(failure ? "hidden" : "flex", "relative min-h-0 min-w-0")}
        style={{ height: native ? undefined : `calc(100cqw * ${size.height / size.width})` }}
      >
        <div
          className={cx(
            !native && "@container-size",
            "relative flex min-h-0 min-w-0 flex-1 overflow-auto bg-fill has-[textarea:focus]:ring-2 has-[textarea:focus]:ring-accent has-[textarea:focus]:ring-inset",
          )}
          tabIndex={native ? 0 : undefined}
          role="region"
          aria-label="Linux desktop"
        >
          <canvas
            ref={canvas}
            role="img"
            aria-label={`Screen of ${name}`}
            className="m-auto max-w-none shrink-0 touch-none self-start"
            style={{
              aspectRatio: `${size.width} / ${size.height}`,
              width: native
                ? size.width / density
                : `min(100cqw, 100cqh * ${size.width / size.height})`,
              height: "auto",
              imageRendering: native ? "pixelated" : "auto",
            }}
          />
          {!live && (
            <p
              role="status"
              className="absolute inset-0 grid place-items-center bg-fill text-small text-muted"
            >
              Waiting for the desktop…
            </p>
          )}
          {controlling && (
            <textarea
              ref={field}
              tabIndex={-1}
              data-desktop-input=""
              onPaste={(event) => {
                event.preventDefault();
                const text = event.clipboardData.getData("text/plain");
                send(() => void paste(text));
              }}
              className="sr-only"
              aria-label="Control desktop. Press F8 for app shortcuts."
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
            />
          )}
        </div>
        <div
          role="status"
          className="pointer-events-none absolute inset-0 grid place-items-center p-2"
        >
          {live && device.isEmpty && (
            <div className="max-w-full rounded-card border border-line bg-sheet px-4 py-2 text-center text-small">
              <p>Nothing is open on this desktop</p>
              <p className="text-muted">Ask the agent to open a program.</p>
            </div>
          )}
        </div>
      </div>
      {controlling && (
        <div className="flex shrink-0 items-center gap-1 px-4 py-2 text-small">
          <span className="flex-1 text-muted">F8 for app shortcuts</span>
          <IconButton
            label="Focus desktop keyboard"
            icon={<Keyboard />}
            onClick={() => field.current?.focus({ preventScroll: true })}
          />
          <IconButton
            label="Copy text from desktop clipboard"
            icon={<Copy />}
            onClick={() => void clipboard(true)}
          />
          <IconButton
            label="Paste text on desktop"
            icon={<ClipboardPaste />}
            onClick={() => {
              field.current?.focus({ preventScroll: true });
              send(() => void clipboard(false));
            }}
          />
        </div>
      )}
      {notice && (
        <p className="px-4 pb-2 text-small" role="status">
          {notice}
        </p>
      )}
    </div>
  );
}
