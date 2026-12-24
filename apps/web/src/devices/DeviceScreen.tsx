import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Device } from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { usePageVisible } from "../ui/usePageVisible";
import { showScreen } from "./screen";
import type { DevicePort } from "./source";

/** How long a picture may take before the wait is told. */
const quietMs = 1_500;

interface Size {
  width: number;
  height: number;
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
  };
}

export function DeviceScreen({ port, device }: { port: DevicePort; device: Device }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const isVisible = usePageVisible();
  const [size, setSize] = useState<Size>({ width: 9, height: 20 });
  const [phase, setPhase] = useState<"quiet" | "waiting" | "shown" | "ended">("quiet");
  const [tries, setTries] = useState(0);
  const { id, name } = device;
  useEffect(() => {
    if (!isVisible) return;
    const timer = setTimeout(() => setPhase((now) => (now === "quiet" ? "waiting" : now)), quietMs);
    const close = showScreen(port, id, canvas.current!, {
      size: (width, height) => setSize({ width, height }),
      drawn: () => setPhase("shown"),
      ended: () => setPhase("ended"),
    });
    return () => {
      clearTimeout(timer);
      close();
    };
  }, [port, id, isVisible, tries]);
  return (
    <div className="flex min-h-0 flex-1 px-4 pt-1 pb-4">
      <div className="@container-size grid min-h-0 min-w-0 flex-1 place-items-center">
        <div
          className="relative grid max-h-full bg-black p-1.5 ring-1 ring-line-strong"
          style={look(size)}
        >
          <canvas
            ref={canvas}
            role="img"
            aria-label={`Screen of ${name}`}
            className="size-full min-h-0 min-w-0"
            style={{ borderRadius: corner(size, 0.08) }}
          />
          {(phase === "waiting" || phase === "ended") && (
            <div
              role="status"
              className="absolute inset-0 flex flex-col items-center justify-center gap-3 p-6 text-center text-white"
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
