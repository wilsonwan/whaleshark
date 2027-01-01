import {
  useEffect,
  useImperativeHandle,
  useRef,
  useState,
  type CSSProperties,
  type Ref,
} from "react";
import type { Device, DeviceInput } from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { usePageVisible } from "../ui/usePageVisible";
import { listenToPerson } from "./input";
import { showScreen, type OpenScreen } from "./screen";
import type { DevicePort, ShownScreen } from "./source";

/** How long a picture may take before the wait is told. */
const quietMs = 1_500;

interface Size {
  width: number;
  height: number;
}

export interface ScreenHandle {
  act(input: DeviceInput): void;
}

/** A part of the shorter side, so that the corners stay round in every shape. */
function corner({ width, height }: Size, part: number): string {
  const radius = Math.min(width, height) * part;
  return `${(radius / width) * 100}% / ${(radius / height) * 100}%`;
}

function look(size: Size): CSSProperties {
  const ratio = size.width / size.height;
  return {
    aspectRatio: `${size.width} / ${size.height}`,
    width: `min(100cqw, 100cqh * ${ratio})`,
    borderRadius: corner(size, 0.1),
    background: "black",
    color: "white",
  };
}

export function DeviceScreen({
  port,
  device,
  takesInput,
  onLive,
  onScreen,
  ref,
}: {
  port: DevicePort;
  device: Device;
  /** Whether the server passes on what the person does. */
  takesInput: boolean;
  /** Tells whether the screen can be touched now. */
  onLive: (isLive: boolean) => void;
  onScreen: (screen: ShownScreen | undefined) => void;
  ref: Ref<ScreenHandle>;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const resumeTyping = useRef(false);
  const open = useRef<OpenScreen | undefined>(undefined);
  const isVisible = usePageVisible();
  const [size, setSize] = useState<Size>({ width: 9, height: 20 });
  const [phase, setPhase] = useState<"quiet" | "waiting" | "shown" | "ended">("quiet");
  const [isVideo, setVideo] = useState(false);
  const [tries, setTries] = useState(0);
  const { id, name, isAsleep } = device;
  const isLive = takesInput && isVideo && phase === "shown";
  useImperativeHandle(ref, () => ({ act: (input) => open.current?.act(input) }), []);
  useEffect(() => {
    if (!isVisible) return;
    const timer = setTimeout(() => setPhase((now) => (now === "quiet" ? "waiting" : now)), quietMs);
    const rememberTyping = () => {
      const target = field.current;
      if (target) resumeTyping.current = target.ownerDocument.activeElement === target;
    };
    const shown = showScreen(port, id, canvas.current!, {
      size: (width, height) => setSize({ width, height }),
      drawn: (video, screen) => {
        onScreen(screen);
        setPhase("shown");
        setVideo(video);
      },
      restarting: () => {
        onScreen(undefined);
        rememberTyping();
        setPhase("waiting");
      },
      ended: () => {
        onScreen(undefined);
        setPhase("ended");
      },
    });
    open.current = shown;
    return () => {
      onScreen(undefined);
      clearTimeout(timer);
      open.current = undefined;
      shown.close();
      rememberTyping();
      setPhase((now) => (now === "shown" ? "waiting" : now));
    };
  }, [port, id, isVisible, tries, onScreen]);
  useEffect(() => {
    onLive(isLive);
    const doc = canvas.current!.ownerDocument;
    if (!isLive) {
      if (!resumeTyping.current) return;
      const cancel = () => {
        resumeTyping.current = false;
      };
      doc.addEventListener("focusin", cancel, { once: true });
      return () => doc.removeEventListener("focusin", cancel);
    }
    const target = field.current!;
    if (resumeTyping.current && doc.activeElement === doc.body)
      target.focus({ preventScroll: true });
    resumeTyping.current = false;
    return listenToPerson(canvas.current!, target, (input) => open.current?.act(input));
  }, [isLive, onLive]);
  return (
    <div className="flex min-h-0 flex-1 px-4 pt-1.5 pb-4">
      <div className="@container-size grid min-h-0 min-w-0 flex-1 place-items-center">
        <div
          className={cx(
            "relative grid max-h-full p-1.5 ring-1 ring-line-strong outline-offset-4 outline-accent",
            "has-[textarea:focus]:outline-3",
          )}
          style={look(size)}
        >
          <canvas
            ref={canvas}
            role="img"
            aria-label={`Screen of ${name}`}
            className={cx("size-full min-h-0 min-w-0 touch-none", isLive && "cursor-pointer")}
            style={{ borderRadius: corner(size, 0.08) }}
          />
          {isLive && (
            <textarea
              ref={field}
              aria-label={`Type on ${name}`}
              autoCapitalize="off"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              className="sr-only"
            />
          )}
          {isAsleep && phase === "shown" && (
            <p
              role="status"
              className="pointer-events-none absolute inset-0 flex items-center justify-center p-6 text-center"
            >
              {isLive ? "The screen is off. Click to turn it on." : "The screen is off"}
            </p>
          )}
          {(phase === "waiting" || phase === "ended") && (
            <div
              role="status"
              className="absolute inset-0 flex flex-col items-center justify-center gap-3 bg-black p-6 text-center"
            >
              {phase === "waiting" ? (
                "Waiting for the picture"
              ) : (
                <>
                  The screen cannot be shown
                  <Button
                    onClick={() => {
                      setPhase("quiet");
                      setTries((n) => n + 1);
                    }}
                  >
                    Try again
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
