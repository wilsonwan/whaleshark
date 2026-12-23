import { useEffect, useState } from "react";
import { downloadPercent, formatSize } from "../dictation/display";
import { useDictationOf, useDictationSource } from "../dictation/source";
import { openSettings } from "../shell/overlays";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import type { Bar } from "./dictate";

function Elapsed({ since }: { since: number }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.floor((now - since) / 1000);
  return (
    <Badge>
      {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
    </Badge>
  );
}

function line(bar: Bar, loading: boolean) {
  switch (bar.kind) {
    case "downloading": {
      const { name, download, bytes } = bar.model;
      const progress =
        download.state === "downloading" ? downloadPercent(download.received, download.total) : 0;
      const size = download.state === "downloading" && download.total ? download.total : bytes;
      return `Downloading ${name}: ${progress}% of ${formatSize(size)}`;
    }
    case "listening":
      return loading ? `Loading ${bar.model}…` : `Listening · ${bar.model} · ${bar.machine}`;
    case "transcribing":
      return `Transcribing… · ${bar.model}`;
    case "recording":
      return "Recording to send as it is";
    default:
      return bar.message;
  }
}

export function DictationBar({ bar, dismiss }: { bar?: Bar; dismiss: () => void }) {
  const active = bar?.kind === "listening" || bar?.kind === "transcribing" ? bar : undefined;
  const own = useDictationSource();
  const status = useDictationOf(active?.source ?? own);
  const engine = status.status === "available" && status.state.engine.state;
  const loading = engine === "starting" || engine === "loading";
  const moved = active?.moved ?? (bar?.kind === "recording" ? bar.moved : undefined);
  const preview = active?.preview;
  const failure = bar?.kind === "downloading" ? bar.failure?.replace(/\p{Cc}/gu, " ") : undefined;
  const message = bar ? line(bar, loading).replace(/\p{Cc}/gu, " ") : "";
  return (
    <>
      <div aria-live="polite" className="sr-only">
        {bar?.kind === "downloading" ? (failure ?? `Downloading ${bar.model.name}`) : message}
      </div>
      {bar && (
        <section aria-label="Dictation" className="box-row flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <span
              className={
                bar.kind === "error" ? "flex-1 wrap-anywhere text-error" : "flex-1 wrap-anywhere"
              }
            >
              <Revealed text={message} />
            </span>
            {bar.kind === "error" && bar.connect && (
              <Button variant="primary" onClick={bar.connect}>
                Connect
              </Button>
            )}
            {bar.kind === "missing" && (
              <Button variant="primary" onClick={bar.download}>
                Download
              </Button>
            )}
            {(bar.kind === "error" || bar.kind === "missing") && bar.choose ? (
              <Button onClick={() => openSettings("dictation")}>Choose another</Button>
            ) : (
              bar.kind === "error" &&
              bar.code && (
                <Button onClick={() => openSettings("dictation")}>Dictation settings</Button>
              )
            )}
            {bar.kind === "listening" && !loading && <Elapsed since={bar.since} />}
            {bar.kind === "recording" && (
              <>
                <Elapsed since={bar.since} />
                <Button onClick={bar.stop}>Stop</Button>
              </>
            )}
            {bar.kind === "listening" && (
              <Button onClick={() => bar.recording.finish()}>Stop</Button>
            )}
            {active ? (
              <Button onClick={active.recording.cancel}>Cancel</Button>
            ) : bar.kind === "recording" ? (
              <Button onClick={bar.cancel}>Cancel</Button>
            ) : bar.kind === "downloading" ? (
              <Button onClick={bar.cancel}>Cancel</Button>
            ) : (
              <Button onClick={dismiss}>Dismiss</Button>
            )}
          </div>
          <div aria-live="polite" className="wrap-anywhere empty:hidden">
            {active?.notice}
          </div>
          {moved && (
            <div role="status" className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 wrap-anywhere">
                <Revealed text={moved} />
              </span>
              <Button onClick={() => openSettings("dictation")}>Dictation settings</Button>
            </div>
          )}
          {bar.kind === "error" && bar.cleanUp && (
            <div role="status" className="wrap-anywhere text-error">
              <Revealed text={bar.cleanUp} />
            </div>
          )}
          {failure && (
            <div className="wrap-anywhere text-error">
              <Revealed text={failure} />
            </div>
          )}
          {preview && (
            <div role="group" aria-label="Live text" className="wrap-anywhere">
              <Badge>Live text</Badge>{" "}
              <Revealed text={preview.committed.replace(/\p{Cc}/gu, " ")} />
              <span className="text-subtle">
                <Revealed text={preview.tentative.replace(/\p{Cc}/gu, " ")} />
              </span>
            </div>
          )}
        </section>
      )}
    </>
  );
}
