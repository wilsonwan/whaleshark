import { CaseSensitive, Regex } from "lucide-react";
import { useRef, type KeyboardEvent } from "react";
import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { FileText } from "./FileText";
import { validQuery, type FilesSearchResult } from "./source";
import type { FilesStore } from "./store";
import { UpdateAfter } from "../connection";

function summary({ files, complete, skipped }: FilesSearchResult) {
  const lines = files.reduce((n, file) => n + file.lines.length + file.more, 0);
  if (!lines && complete && !skipped) return "No results";
  return `${lines} matching ${lines === 1 ? "line" : "lines"} in ${files.length} ${files.length === 1 ? "file" : "files"}`;
}

export function Search({ store }: { store: FilesStore }) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);
  const { query, options, results } = store;
  const invalid = !!query && !validQuery(query);
  const failure = results && !results.ok ? results.failure : null;
  const result = results?.ok ? results.value : null;
  function navigate(event: KeyboardEvent<HTMLButtonElement>) {
    const rows = [...list.current!.querySelectorAll("button")];
    const i = rows.indexOf(event.currentTarget);
    if (event.key === "ArrowDown") rows[i + 1]?.focus();
    else if (event.key === "ArrowUp") rows[i - 1]?.focus();
    else if (event.key === "Escape") input.current?.focus();
    else return;
    event.preventDefault();
  }
  return (
    <>
      <div className="flex items-center gap-1 px-2 pb-1">
        <Input
          ref={input}
          data-files-search=""
          type="search"
          aria-label="Search in files"
          placeholder="Search in files"
          value={query}
          aria-invalid={invalid || (options.regex && failure?.code === "invalid_params")}
          onChange={(e) => store.edit(e.target.value)}
          onPaste={(event) => {
            const text = event.clipboardData.getData("text");
            if (text.includes("\r") || text.includes("\n") || text.includes("\0")) {
              event.preventDefault();
              store.edit(text);
            }
          }}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              if (!e.repeat) store.search();
            } else if (e.key === "Escape") store.edit("");
            else if (e.key === "ArrowDown") list.current?.querySelector("button")?.focus();
            else return;
            e.preventDefault();
          }}
        />
        <IconButton
          label="Match case"
          icon={<CaseSensitive />}
          pressed={options.caseSensitive}
          onPressedChange={(caseSensitive) => store.edit(query, { ...options, caseSensitive })}
        />
        <IconButton
          label="Regular expression"
          icon={<Regex />}
          pressed={options.regex}
          onPressedChange={(regex) => store.edit(query, { ...options, regex })}
        />
      </div>
      {query ? (
        <div className="min-h-0 flex-1 overflow-auto px-3 text-small">
          <div role="status">
            {invalid ? (
              "Enter 1 to 1,000 characters without NUL or line breaks."
            ) : failure ? (
              <>
                {failure.code === "superseded"
                  ? "Another search replaced this one."
                  : plainText(failure.message)}{" "}
                <Button onClick={store.search}>Try again</Button>
                <UpdateAfter failure={failure} updated={store.search} />
              </>
            ) : result ? (
              <>
                {summary(result)}
                {!result.complete ? <p>Not every match is shown. Narrow the search.</p> : null}
                {result.skipped ? (
                  <p>
                    Skipped {result.skipped} matching {result.skipped === 1 ? "line" : "lines"} with
                    a path or text that was not UTF-8.
                  </p>
                ) : null}
              </>
            ) : (
              "Searching…"
            )}
          </div>
          {result ? (
            <ul ref={list} aria-label="Search results">
              {result.files.map(({ path, lines, more }) => (
                <li key={path}>
                  <h3 className="mt-1 truncate font-medium">
                    <PathText text={path} /> ({lines.length + more})
                  </h3>
                  {lines.map((hit) => (
                    <button
                      key={hit.line}
                      type="button"
                      onKeyDown={navigate}
                      onClick={() => store.open(path, hit)}
                      className="flex w-full gap-2 rounded-row px-2 py-1 text-left font-code hover:bg-hover"
                    >
                      <span className="text-muted">{hit.line}</span>
                      <span className="min-w-0 break-all whitespace-pre-wrap">
                        {hit.cut === "start" || hit.cut === "both" ? "…" : null}
                        <FileText text={hit.text} hit={hit} />
                        {hit.cut === "end" || hit.cut === "both" ? "…" : null}
                      </span>
                    </button>
                  ))}
                  {more ? (
                    <p>
                      {more} more matching {more === 1 ? "line" : "lines"}
                    </p>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </>
  );
}
