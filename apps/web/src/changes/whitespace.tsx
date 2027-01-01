import { gitWhitespaceOnlyFeature, type GitComparison } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { useGitConnection, useGitSource, type DiffSide } from "../git";
import { hasFeature, useConnection } from "../sessions";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { count } from "../ui/count";
import { keepElement, SteadyPlace } from "../ui/SteadyPlace";

/** What Changes does with the files that have only whitespace changes. */
export interface WhitespaceChoice {
  ignored: boolean;
  /** Whether the person asked to see the files that are hidden. */
  shown: boolean;
  show: (shown: boolean) => void;
  /** The file a link or a comment led to. It is never hidden. */
  led: ChangesPlace | null;
}

/** A file of Changes, by its path there or by the path that comments give it. */
export interface ChangesPlace {
  path: string;
  comment?: true;
  section?: DiffSide;
}

interface PlacedFile {
  path: string;
  commentPath: string | null;
  side?: string;
}

/** The file that a place means: the one on its side when there is one, else the first. */
export function fileAt<File>(
  files: readonly File[],
  place: ChangesPlace,
  read: (file: File) => PlacedFile,
): File | undefined {
  const same = files.filter((file) => {
    const { path, commentPath } = read(file);
    return (place.comment ? commentPath : path) === place.path;
  });
  return same.find((file) => read(file).side === place.section) ?? same[0];
}

interface Answer {
  key: string;
  connection: number;
  asOf: object;
  attempt: number;
  /** Null when it could not be read. */
  files: ReadonlySet<string> | null;
}

const fileKey = (side: string, path: string) => `${side}\n${path}`;
const none: ReadonlySet<string> = new Set();

/** Asks once for each `asOf`, the reading of the list. Until its answer comes, the last one counts. */
function useWhitespaceOnly(
  session: string,
  sides: readonly DiffSide[],
  commit: string | undefined,
  asOf: object | null,
  ignored: boolean,
  comparison?: GitComparison,
) {
  const source = useGitSource();
  const connection = useGitConnection();
  const offered = hasFeature(useConnection(), gitWhitespaceOnlyFeature);
  const [supported, setSupported] = useState(offered);
  if (connection !== null && supported !== offered) setSupported(offered);
  const [attempt, setAttempt] = useState(0);
  const [last, setLast] = useState<Answer>();
  const key = JSON.stringify([session, commit, sides, comparison]);
  const answer = last?.key === key && last.connection === connection ? last : undefined;
  const wanted = ignored && supported;
  const answered = answer?.asOf === asOf && answer?.attempt === attempt;
  useEffect(() => {
    if (!wanted || connection === null || !asOf || answered) return;
    let live = true;
    const [id, one, all] = JSON.parse(key) as [string, string | null, DiffSide[]];
    const reads = all.map(async (side) => {
      const outcome = await source.whitespaceOnly(id, {
        side,
        ...(comparison && { comparison }),
        ...(one && { commit: one }),
      });
      return outcome.ok ? outcome.value.paths.map((path) => fileKey(side, path)) : null;
    });
    void Promise.all(reads).then((read) => {
      if (!live) return;
      const files = read.some((paths) => !paths) ? null : new Set(read.flatMap((paths) => paths!));
      setLast({ key, connection, asOf, attempt, files });
    });
    return () => {
      live = false;
    };
  }, [source, wanted, connection, asOf, answered, key, attempt, comparison]);
  const failed = wanted && (connection === null || answer?.files === null);
  return {
    files: (wanted && answer?.files) || none,
    failed,
    retry:
      failed && connection !== null && answer?.attempt === attempt
        ? () => setAttempt(attempt + 1)
        : undefined,
  };
}

export function useHiddenFiles<File>(
  files: readonly File[],
  read: (file: File) => PlacedFile & { side: DiffSide },
  {
    session,
    sides,
    commit,
    comparison,
    asOf,
    choice,
  }: {
    session: string;
    sides: readonly DiffSide[];
    commit?: string;
    comparison?: GitComparison;
    asOf: object | null;
    choice: WhitespaceChoice;
  },
) {
  const only = useWhitespaceOnly(session, sides, commit, asOf, choice.ignored, comparison);
  const isHidden = (file: File) => {
    const { side, path } = read(file);
    return only.files.has(fileKey(side, path));
  };
  const hidden = only.files.size ? files.filter(isHidden) : [];
  const rest = hidden.length ? files.filter((file) => !isHidden(file)) : files;
  const led = choice.led && hidden.length && fileAt([...rest, ...hidden], choice.led, read);
  const shown = choice.shown || (!!led && isHidden(led));
  const shownFiles = shown ? files : rest;
  return {
    files: shownFiles,
    /** Whether files are hidden and none is left. */
    allHidden: hidden.length > 0 && shownFiles.length === 0,
    line: (
      <WhitespaceLine
        hidden={hidden.length}
        shown={shown}
        show={choice.show}
        failed={only.failed}
        retry={only.retry}
        listed={shownFiles.map((file) => read(file).side + read(file).path).join("\n")}
      />
    ),
  };
}

const filesText = (files: number, one: string, more: string) =>
  files === 1 ? `1 file ${one}` : `${count(files)} files ${more}`;

function WhitespaceLine({
  hidden,
  shown,
  show,
  failed,
  retry,
  listed,
}: {
  hidden: number;
  shown: boolean;
  show: (shown: boolean) => void;
  failed: boolean;
  retry: (() => void) | undefined;
  /** Names the files in the list, which changes with it. */
  listed: string;
}) {
  const text = failed
    ? "Files with only whitespace changes could not be found."
    : hidden === 0
      ? ""
      : shown
        ? filesText(hidden, "has only whitespace changes.", "have only whitespace changes.")
        : filesText(
            hidden,
            "is hidden because only its whitespace changed.",
            "are hidden because only their whitespace changed.",
          );
  const them = hidden === 1 ? "it" : "them";
  return (
    <SteadyPlace change={listed} find={filesInView}>
      <div className={cx(text && "flex flex-wrap items-center gap-x-4 px-3 py-1 text-small")}>
        <p role="status" className="min-w-0 text-muted">
          {text}
        </p>
        {text ? (
          <Button
            size="small"
            variant="quiet"
            className="-ml-3"
            disabled={failed && !retry}
            onClick={failed ? retry : () => show(!shown)}
          >
            {failed ? "Try again" : `${shown ? "Hide" : "Show"} ${them}`}
          </Button>
        ) : null}
      </div>
    </SteadyPlace>
  );
}

function filesInView(line: HTMLElement) {
  const scroller = line.parentElement;
  if (!scroller) return null;
  const { top } = scroller.getBoundingClientRect();
  const keep = [...scroller.querySelectorAll("section[data-path]")].filter(
    (section) => section.getBoundingClientRect().bottom > top,
  );
  return { scroller, keep: keep.map(keepElement) };
}
