import type { ProofShows } from "@whaleshark/protocol";
import { LoaderCircle, Pause, Play, Volume2, VolumeX } from "lucide-react";
import {
  useContext,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  createNarrator,
  deviceSpeech,
  ReadingSession,
  useReadAloud,
  useVoice,
  webAudioOutput,
} from "../read-aloud";
import { useSavedSetting } from "../saved-settings";
import { openSettings } from "../shell";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Film, sentenceAt } from "./film";
import { frameOf } from "./frame";
import { MarkedPicture } from "./MarkedPicture";
import { momentText } from "./notes";
import type { StageProps } from "./PictureStage";
import type { Note } from "./reviews";
import { type Moment, TimeLine } from "./TimeLine";
import { useVideo } from "./use-video";

type Video = Extract<ProofShows, { kind: "video" }>;

function syncPicture(picture: HTMLVideoElement | null, film: Film) {
  const time = film.state().time / 1000;
  if (picture && picture.currentTime !== time) picture.currentTime = time;
}

export function VideoStage({
  session,
  item,
  title,
  video,
  chosen,
  moments,
  pinsOn,
  onMark,
  onChoose,
  onLeave,
  box,
}: StageProps & {
  video: Video;
  chosen: Note | undefined;
  moments: readonly Moment[];
  /** Closes the review, to choose a voice. */
  onLeave: () => void;
}) {
  const { duration, sentences } = video;
  const read = useVideo(session, item, video.size);
  const [film] = useState(() => new Film(duration, sentences));
  const { time, isPlaying } = useSyncExternalStore(film.subscribe, film.state);
  const picture = useRef<HTMLVideoElement>(null);
  const [cannotPlay, setCannotPlay] = useState(false);
  const [silence, setSilence] = useState<string>();
  const tools = useReadAloud();
  const voice = useVoice(useContext(ReadingSession)?.machine ?? "");
  const [isAloud, setAloud] = useSavedSetting("proofs.aloud");
  const isSounding = isAloud && voice.ready && !!tools;
  const url = read.state === "shown" ? read.url : undefined;

  const readVoice = useRef(voice.read);
  useLayoutEffect(() => {
    readVoice.current = voice.read;
  });
  useEffect(() => {
    const request = isSounding ? readVoice.current() : null;
    if (!request || !tools || !sentences.length) return;
    const narrator = createNarrator({
      texts: sentences.map(({ text }) => text),
      voice: request,
      sourceFor: tools.sourceFor,
      output: webAudioOutput,
      speech: deviceSpeech,
      onFailure: setSilence,
    });
    film.narrate(narrator);
    return () => {
      film.narrate(undefined);
      narrator.close();
    };
  }, [film, isSounding, tools, sentences]);

  useEffect(() => {
    if (url === undefined) return;
    let frame = 0;
    const next = (now: number) => {
      const shown = picture.current;
      const runs = shown && !shown.paused && !shown.ended;
      film.tick(now, runs ? shown.currentTime * 1000 : undefined);
      const { time, isPlaying, isWaiting } = film.state();
      if (shown) {
        const shouldRun = isPlaying && !isWaiting && time < shown.duration * 1000;
        if (shouldRun && shown.paused && !shown.ended) void shown.play().catch(() => {});
        else if (!shouldRun && !shown.paused) shown.pause();
      }
      frame = requestAnimationFrame(next);
    };
    frame = requestAnimationFrame(next);
    return () => cancelAnimationFrame(frame);
  }, [film, url]);

  function seek(to: number) {
    film.seek(to);
    syncPicture(picture.current, film);
  }
  const chosenAt = chosen?.at;
  useEffect(() => {
    if (chosenAt === undefined) return;
    if (film.state().time !== chosenAt) {
      film.pause();
      film.seek(chosenAt);
    }
    syncPicture(picture.current, film);
  }, [film, chosenAt, chosen?.id, url]);

  function toggle() {
    if (isPlaying) return film.pause();
    onChoose(-1);
    tools?.player.stop();
    if (time >= duration) seek(0);
    film.play();
  }
  function toggleSound() {
    if (voice.ready) return setAloud(!isAloud);
    setAloud(true);
    onLeave();
    openSettings("read-aloud");
  }
  if (read.state === "waiting")
    return (
      <LoaderCircle
        role="img"
        aria-label="Loading video"
        className="size-6 animate-spin text-muted"
      />
    );
  if (read.state === "missing" || cannotPlay)
    return (
      <div className="flex flex-col items-center gap-3">
        <p role="alert">
          {read.state === "missing" ? (
            <Revealed text={read.message} />
          ) : (
            "This app cannot play the video."
          )}
        </p>
        {read.state === "missing" && <Button onClick={read.retry}>Try again</Button>}
      </div>
    );
  const caption = sentenceAt(sentences, time);
  return (
    <div className="flex h-full w-full flex-col items-center gap-3">
      <div className="[container-type:size] flex min-h-0 w-full flex-1 items-center justify-center">
        <MarkedPicture
          pins={isPlaying ? [] : pinsOn((mark) => mark.at === time)}
          onMark={(place) => {
            film.pause();
            const frame = picture.current && frameOf(picture.current);
            if (frame) onMark({ ...place, at: film.state().time, frame });
          }}
          onChoose={onChoose}
          box={!isPlaying && chosenAt === time && box}
        >
          <video
            ref={picture}
            aria-label={title}
            muted
            playsInline
            preload="auto"
            src={read.url}
            onLoadedMetadata={({ currentTarget }) => syncPicture(currentTarget, film)}
            onError={() => setCannotPlay(true)}
            className="block max-h-[100cqh] max-w-[100cqw] rounded-row"
          />
        </MarkedPicture>
      </div>
      {sentences.length > 0 && (
        <p className="flex min-h-10 max-w-160 items-center text-center text-balance wrap-anywhere">
          {caption && <Revealed text={caption.text} />}
        </p>
      )}
      <div className="flex w-full max-w-160 items-center gap-3">
        <IconButton
          label={isPlaying ? "Pause" : "Play"}
          icon={isPlaying ? <Pause /> : <Play />}
          onClick={toggle}
        />
        <TimeLine
          time={time}
          duration={duration}
          moments={moments}
          onSeek={(to) => {
            onChoose(-1);
            seek(to);
          }}
          onChoose={onChoose}
        />
        <span className="shrink-0 text-small text-muted tabular-nums">
          {momentText(time)} / {momentText(duration)}
        </span>
        {tools && sentences.length > 0 && (
          <IconButton
            label={voice.ready ? "Read aloud" : "Read aloud: choose a voice"}
            aria-pressed={isSounding}
            icon={isSounding ? <Volume2 /> : <VolumeX />}
            onClick={toggleSound}
          />
        )}
      </div>
      {silence !== undefined && isSounding && (
        <p className="text-small text-muted wrap-anywhere">
          <Revealed text={silence} />
        </p>
      )}
    </div>
  );
}
