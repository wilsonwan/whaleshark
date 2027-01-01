import { mediaFeature, mediaTypeFor } from "@whaleshark/protocol";
import { Download, LoaderCircle } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { PlaybackButton } from "../ui/PlaybackButton";
import { IconButton } from "../ui/IconButton";
import { useConnection, useSource } from "./data";
import { momentText, TimeLine } from "../ui/TimeLine";
import { useFileActions } from "./FileActions";
import { startupDesktop } from "../desktop";
import type { Playback } from "../media";

type Props = (
  | { session: string; path: string; attachment?: never; mission?: never; file?: never }
  | { session?: never; path?: never; attachment: string; mission?: never; file?: never }
  | { session?: never; path?: never; attachment?: never; mission: string; file: string }
) & {
  draft?: boolean;
  version?: string;
  name: string;
  otherwise?: ReactNode;
  children?: ReactNode;
};

export function MediaFile(props: Props) {
  const connection = useConnection();
  if (
    connection.source !== "server" ||
    connection.state.state !== "connected" ||
    !connection.state.features.includes(mediaFeature)
  )
    return props.otherwise;
  return (
    <Player
      key={JSON.stringify([
        connection.state.machine,
        connection.state.connection,
        props.session,
        props.path,
        props.attachment,
        props.mission,
        props.file,
        props.version,
      ])}
      {...props}
    />
  );
}

function Player({
  draft,
  session,
  path,
  name,
  version,
  attachment,
  mission,
  file,
  children,
}: Props) {
  const source = useSource();
  const [stream, setStream] = useState<Playback>();
  const actions = useFileActions(
    draft || mission !== undefined
      ? undefined
      : {
          name,
          version: version ?? stream?.version,
          source: attachment !== undefined ? { attachment } : { session, path },
        },
  );
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveFailed, setSaveFailed] = useState(false);
  const [time, setTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [ready, setReady] = useState(false);
  const [playing, setPlaying] = useState(false);
  const player = useRef<HTMLVideoElement>(null);
  const video = mediaTypeFor(name)?.startsWith("video/");
  useEffect(() => {
    let closed = false;
    let current: Playback | undefined;
    const from =
      attachment !== undefined
        ? { attachment }
        : mission !== undefined
          ? { mission, file }
          : { session, path };
    void source.openMedia(from, name, version).then((reply) => {
      if (!reply.ok) {
        if (!closed) setFailed(true);
        return;
      }
      current = reply.value;
      if (closed) current.close();
      else setStream(current);
    });
    return () => {
      closed = true;
      current?.close();
    };
  }, [source, session, path, name, version, attachment, mission, file]);
  async function save() {
    if (!stream) return;
    setSaving(true);
    try {
      setSaveFailed(!(await stream.save()));
    } catch {
      setSaveFailed(true);
    } finally {
      setSaving(false);
    }
  }
  function toggle() {
    const element = player.current;
    if (!element) return;
    if (!element.paused) element.pause();
    else
      void element.play().catch((reason: unknown) => {
        if (!(reason instanceof DOMException && reason.name === "AbortError")) setFailed(true);
      });
  }
  return (
    <span
      {...actions.events}
      data-reading-length={0}
      className={`my-1 flex ${version ? "w-full" : "w-96"} max-w-full min-w-0 flex-col gap-1 text-small first:mt-0 last:mb-0`}
    >
      {children}
      {stream && !failed && (
        <video
          aria-label={name}
          ref={player}
          playsInline
          preload="metadata"
          src={stream.url}
          className={
            video
              ? `block ${version ? "max-h-[45vh]" : "max-h-64"} w-full rounded-row object-contain`
              : "hidden"
          }
          onLoadedMetadata={({ currentTarget }) => {
            setReady(true);
            if (Number.isFinite(currentTarget.duration))
              setDuration(Math.round(currentTarget.duration * 1000));
          }}
          onDurationChange={({ currentTarget }) => {
            if (Number.isFinite(currentTarget.duration))
              setDuration(Math.round(currentTarget.duration * 1000));
          }}
          onTimeUpdate={({ currentTarget }) =>
            setTime(Math.round(currentTarget.currentTime * 1000))
          }
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
          onError={() => setFailed(true)}
        />
      )}
      <span className="flex items-center gap-2 text-muted">
        {failed ? (
          <span role="alert" className="flex-1">
            {stream ? "This app cannot play this file." : "Could not open the file."}
          </span>
        ) : ready || duration > 0 ? (
          <>
            <PlaybackButton playing={playing} label={name} onClick={toggle} />
            {duration > 0 && (
              <>
                <TimeLine
                  time={time}
                  duration={duration}
                  moments={[]}
                  onSeek={(to) => {
                    if (player.current) player.current.currentTime = to / 1000;
                  }}
                  onChoose={() => {}}
                />
                <span className="shrink-0 tabular-nums">
                  {momentText(time)} / {momentText(duration)}
                </span>
              </>
            )}
          </>
        ) : (
          <LoaderCircle aria-label="Loading" className="size-4 animate-spin" />
        )}
        {actions.button}
        {actions.controls}
        {stream && (
          <IconButton
            label={"Save " + name}
            icon={<Download />}
            disabled={saving}
            onClick={
              (stream.version || startupDesktop.fileAction) && actions.save
                ? actions.save
                : () => void save()
            }
          />
        )}
      </span>
      {saveFailed && (
        <span role="alert" className="text-error">
          Could not save the file.
        </span>
      )}
    </span>
  );
}
