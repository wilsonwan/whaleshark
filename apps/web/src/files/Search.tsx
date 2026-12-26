import { CaseSensitive, Regex } from "lucide-react";
import { useRef } from "react";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import type { FileMarks } from "./marks";
import { SearchResults } from "./SearchResults";
import { validQuery } from "./source";
import type { FilesStore } from "./store";

export function Search({ store, marks }: { store: FilesStore; marks: FileMarks }) {
  const input = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const { query, options, results } = store;
  const invalid = !!query && !validQuery(query);
  const refused = results?.ok === false && results.failure.code === "invalid_params";
  return (
    <>
      <div className="flex items-center gap-1 px-2 pb-1">
        <Input
          ref={input}
          data-files-search=""
          type="search"
          aria-label="Name, or words in a file"
          placeholder="Name, or words in a file"
          value={query}
          aria-invalid={invalid || (options.regex && refused)}
          onChange={(e) => store.edit(e.target.value)}
          onPaste={(event) => {
            const text = event.clipboardData.getData("text");
            if (text.includes("\r") || text.includes("\n") || text.includes("\0")) {
              event.preventDefault();
              store.edit(text);
            }
          }}
          onKeyDown={(e) => {
            if (e.defaultPrevented || e.nativeEvent.isComposing) return;
            if (e.key === "Enter") {
              if (!e.repeat) store.search();
            } else if (e.key === "Escape") store.edit("");
            else if (e.key === "ArrowDown") list.current?.querySelector("button")?.focus();
            else return;
            e.preventDefault();
          }}
        />
        {query ? (
          <>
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
          </>
        ) : null}
      </div>
      {query ? (
        <SearchResults
          store={store}
          marks={marks}
          list={list}
          leave={() => input.current?.focus()}
        />
      ) : null}
    </>
  );
}
