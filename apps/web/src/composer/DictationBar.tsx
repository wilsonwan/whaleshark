import { useSpeechMachines, useSpeechStatuses, useSpeechTarget } from "../dictation";
import { useEffect, useState } from "react";
import { openSettings } from "../shell/overlays";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import type { Bar } from "./dictate";
import type { Draft } from "./drafts";
import { useModelLoading } from "./model-loading";
import { UpdateHere } from "../connection";

const plain = (text: string) => text.replace(/\p{Cc}/gu, " ");

function line(bar: Bar): string | undefined {
  switch (bar.kind) {
    case "listening":
    case "transcribing":
      return bar.notice;
    case "recording":
      return undefined;
    default:
      return bar.message;
  }
}

function spoken(bar: Bar, loading: boolean): string {
  switch (bar.kind) {
    case "listening":
      if (bar.replay) return "Turning the recording into text";
      return loading ? "Loading the model. Dictation listens." : "Dictation listens";
    case "transcribing":
      return bar.send
        ? "Dictation writes the last words and then sends the message"
        : "Dictation stopped listening and writes the last words";
    case "recording":
      return bar.sending ? "Sending the recording" : "Recording";
    default:
      return bar.message;
  }
}

const endings: Partial<Record<Bar["kind"], string>> = {
  listening: "Dictation ended",
  transcribing: "Dictation ended",
  recording: "Recording ended",
};

/** What was said last of the draft, so that the end of a dictation can be said. */
function useSpoken(draft: Draft, bar: Bar | undefined): string {
  const loading = useModelLoading(bar);
  const [last, setLast] = useState({ draft, kind: bar?.kind });
  if (last.draft !== draft || (bar && last.kind !== bar.kind)) setLast({ draft, kind: bar?.kind });
  if (bar) return plain(spoken(bar, loading));
  return (last.draft === draft && last.kind && endings[last.kind]) || "";
}

/** The row over a box for what a person must read or decide about its dictation. */
export function DictationBar({ draft, bar }: { draft: Draft; bar?: Bar }) {
  const said = useSpoken(draft, bar);
  const running =
    bar?.kind === "listening" || bar?.kind === "transcribing" || bar?.kind === "recording";
  const moved = running ? bar.moved : undefined;
  const message = bar && line(bar);
  return (
    <>
      <div aria-live="polite" className="sr-only">
        {said}
      </div>
      {bar && (message || moved) && (
        <section aria-label="Dictation" className="box-row flex flex-col gap-1">
          {message && (
            <div className="flex flex-wrap items-center gap-2">
              <span
                aria-live={running ? "polite" : undefined}
                className={
                  bar.kind === "error"
                    ? "min-w-40 flex-1 wrap-anywhere text-error"
                    : "flex-1 wrap-anywhere"
                }
              >
                <Revealed text={plain(message)} />
              </span>
              {bar.kind === "error" && bar.retrySession !== undefined && (
                <Reconnect draft={draft} session={bar.retrySession} />
              )}
              {bar.kind === "error" && bar.outdated !== undefined && (
                <UpdateHere
                  machine={bar.outdated}
                  updated={() => draft.update({ dictation: undefined })}
                />
              )}
              {bar.kind === "error" && bar.choose ? (
                <Button onClick={() => openSettings("dictation")}>Choose another</Button>
              ) : (
                bar.kind === "error" &&
                bar.code && (
                  <Button onClick={() => openSettings("dictation")}>Dictation settings</Button>
                )
              )}
              {!running && (
                <Button onClick={() => draft.update({ dictation: undefined })}>Dismiss</Button>
              )}
            </div>
          )}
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
        </section>
      )}
    </>
  );
}

function Reconnect({ draft, session }: { draft: Draft; session: string }) {
  useSpeechStatuses(useSpeechMachines());
  const target = useSpeechTarget(session)();
  const ready = target.ok;
  useEffect(() => {
    if (ready) draft.update({ dictation: undefined });
  }, [draft, ready]);
  if (target.ok) return null;
  const { connect, alternative } = target;
  return (
    <>
      {connect && (
        <Button variant="primary" onClick={connect}>
          Connect
        </Button>
      )}
      {alternative && (
        <Button
          onClick={() => {
            alternative.choose();
            draft.update({ dictation: undefined });
          }}
        >
          Use {alternative.name}
        </Button>
      )}
    </>
  );
}
