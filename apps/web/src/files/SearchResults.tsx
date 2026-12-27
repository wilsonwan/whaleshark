import { File } from "lucide-react";
import { type KeyboardEvent, type RefObject, useRef, useState } from "react";
import { UpdateAfter } from "../connection";
import { PathText, plainText, splitPath } from "../git";
import { errorCode } from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { FileText } from "./FileText";
import { type FileMarks, MarkLabel } from "./marks";
import { type FilesSearchResult, validQuery } from "./source";
import type { FilesStore } from "./store";

const namesAtFirst = 5;
const row = "flex w-full gap-2 rounded-row px-2 py-1 text-left hover:bg-hover";

type Move = (event: KeyboardEvent<HTMLButtonElement>) => void;

function summary({ files, complete, skipped }: FilesSearchResult) {
  const lines = files.reduce((n, file) => n + file.lines.length + file.more, 0);
  if (!lines && complete && !skipped) return "";
  return `${lines} matching ${lines === 1 ? "line" : "lines"} in ${files.length} ${files.length === 1 ? "file" : "files"}`;
}

function Names({ store, marks, move }: { store: FilesStore; marks: FileMarks; move: Move }) {
  const [allFor, setAllFor] = useState<string>();
  const paths = store.found?.ok ? store.found.value.paths : [];
  if (!paths.length) return null;
  const shown = allFor === store.query ? paths : paths.slice(0, namesAtFirst);
  return (
    <>
      <ul aria-label="Files with this name" className="pb-2">
        {shown.map((path) => {
          const { name, folder } = splitPath(path);
          const mark = marks.get(path);
          return (
            <li key={path}>
              <button
                type="button"
                title={plainText(path)}
                onKeyDown={move}
                onClick={() => store.open(path)}
                className={`${row} items-center`}
              >
                <File aria-hidden className="size-4 shrink-0 text-muted" />
                <span className="max-w-full shrink-0 truncate">
                  <PathText text={name} />
                </span>
                <span className="min-w-0 flex-1 truncate text-muted">
                  <PathText text={folder} />
                </span>
                {mark ? <MarkLabel mark={mark} /> : null}
              </button>
            </li>
          );
        })}
      </ul>
      {shown.length < paths.length ? (
        <Button size="small" variant="quiet" onClick={() => setAllFor(store.query)}>
          Show more files
        </Button>
      ) : null}
    </>
  );
}

function Status({ store }: { store: FilesStore }) {
  const { query, results, found } = store;
  if (!validQuery(query)) return "Enter 1 to 1,000 characters without NUL or line breaks.";
  if (results?.ok === false) {
    const { failure } = results;
    return (
      <>
        {failure.code === "superseded"
          ? "Another search replaced this one."
          : plainText(failure.message)}{" "}
        <Button onClick={store.search}>Try again</Button>
        <UpdateAfter failure={failure} updated={store.search} />
      </>
    );
  }
  if (!results) return "Searching…";
  const { value } = results;
  const lines = summary(value);
  const nameFailure = found?.ok === false && found.failure.code !== errorCode.unknownMethod;
  const noNames = !found?.ok || (found.value.complete && !found.value.paths.length);
  return (
    <>
      {lines}
      {store.findingNames ? (
        <p>Searching file names…</p>
      ) : nameFailure ? (
        <p>
          File names could not be searched. {plainText(found.failure.message)}{" "}
          <Button onClick={store.retryNames}>Try again</Button>
        </p>
      ) : (
        !lines && noNames && "No results"
      )}
      {!value.complete ? <p>Not every match is shown. Narrow the search.</p> : null}
      {value.skipped ? (
        <p>
          Skipped {value.skipped} matching {value.skipped === 1 ? "line" : "lines"} with a path or
          text that was not UTF-8.
        </p>
      ) : null}
    </>
  );
}

/** The files whose name matches, then the lines that do. */
export function SearchResults({
  store,
  marks,
  list,
  leave,
}: {
  store: FilesStore;
  marks: FileMarks;
  list: RefObject<HTMLDivElement | null>;
  leave: () => void;
}) {
  const own = useRef<HTMLDivElement>(null);
  const files = store.results?.ok ? store.results.value.files : [];
  const move: Move = (event) => {
    const rows = [...own.current!.querySelectorAll<HTMLButtonElement>("li button")];
    const i = rows.indexOf(event.currentTarget);
    if (event.key === "ArrowDown") rows[i + 1]?.focus();
    else if (event.key === "ArrowUp") rows[i - 1]?.focus();
    else if (event.key === "Escape") leave();
    else return;
    event.preventDefault();
  };
  return (
    <div
      ref={(element) => {
        own.current = element;
        list.current = element;
      }}
      className="min-h-0 flex-1 overflow-auto px-2 text-small"
    >
      <Names store={store} marks={marks} move={move} />
      <div role="status" className="px-2 text-muted">
        <Status store={store} />
        {!store.findingNames && store.found?.ok && !store.found.value.complete ? (
          <p>Not every file was searched.</p>
        ) : null}
      </div>
      {files.length ? (
        <ul aria-label="Search results">
          {files.map(({ path, lines, more }) => {
            const mark = marks.get(path);
            return (
              <li key={path}>
                <h3 className="mt-2 flex gap-2 px-2 font-medium">
                  <span className="min-w-0 truncate" title={plainText(path)}>
                    <PathText text={path} /> ({lines.length + more})
                  </span>
                  {mark ? <MarkLabel mark={mark} /> : null}
                </h3>
                {lines.map((hit) => (
                  <button
                    key={hit.line}
                    type="button"
                    onKeyDown={move}
                    onClick={() => store.open(path, hit)}
                    className={`${row} font-code`}
                  >
                    <span className="text-muted">{hit.line}</span>
                    <span className="min-w-0 wrap-break-word whitespace-pre-wrap">
                      {hit.cut === "start" || hit.cut === "both" ? "…" : null}
                      <FileText text={hit.text} hit={hit} />
                      {hit.cut === "end" || hit.cut === "both" ? "…" : null}
                    </span>
                  </button>
                ))}
                {more ? (
                  <p className="px-2 text-muted">
                    {more} more matching {more === 1 ? "line" : "lines"}
                  </p>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
