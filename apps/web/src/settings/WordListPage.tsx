import { useOrderedFolders } from "../folder-pins";
import { errorCode, wordListLimit, type WordListTerm } from "@whaleshark/protocol";
import { Pencil, Search, Trash2 } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { dictationMessage } from "../dictation/display";
import { useDictation, useDictationSource } from "../dictation/source";
import { inSentence, useMachineName } from "../machines/name";
import { useSource, splitId } from "../sessions";
import { openWordList, useOverlays } from "../shell/overlays";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Select } from "../ui/SearchSelect";
import { Tooltip } from "../ui/Tooltip";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";
import { useTermWrite, TermDialog, type TermAction, fullList, updateServer } from "./TermDialog";
import { UnavailableDictation } from "./UnavailableDictation";
import { UpdateAfter } from "../connection";

export function WordListPage() {
  const status = useDictation();
  const source = useDictationSource();
  const directory = useSource();
  const state = useOrderedFolders();
  const { wordList } = useOverlays();
  const machine = wordList?.machine ?? directory.machineId ?? "local";
  const name = inSentence(useMachineName(machine) ?? "this connection");
  const chosen = wordList?.route === directory.routeKey ? wordList?.project : null;
  const projects = state?.projects.filter((project) => project.machine === machine) ?? [];
  const selected = projects.find((project) => project.id === chosen);
  const project = selected && directory.forMachine ? splitId(selected.id)?.id : selected?.id;
  const selectId = useId();
  const [action, setAction] = useState<TermAction | null>(null);
  return (
    <SettingsPageBody>
      {source.sample && (
        <p className="text-small text-muted">
          This page shows sample data. It is not connected to a server.
        </p>
      )}
      {status.status === "unavailable" ? (
        <UnavailableDictation reason={status.reason} />
      ) : (
        <SettingsGroup
          label="Word list"
          note={
            <p className="pb-2 text-small text-muted wrap-anywhere">
              {selected ? (
                <>
                  Used first when you dictate in this folder on <Revealed text={name} />.
                </>
              ) : (
                "Words that dictation should spell right."
              )}
            </p>
          }
        >
          <Terms
            key={selected?.id ?? ""}
            project={project ?? null}
            action={action}
            setAction={setAction}
            list={
              <Select
                id={selectId}
                aria-label="Word list"
                className="w-auto"
                items={[
                  { value: "", label: "Yours" },
                  ...projects.map(({ id, name }) => ({ value: id, label: name })),
                ]}
                value={selected?.id ?? ""}
                onValueChange={(id) => openWordList(machine, id || null, directory.routeKey)}
              />
            }
          />
        </SettingsGroup>
      )}
      {action && (
        <TermDialog
          action={action}
          close={() => setAction((current) => (current === action ? null : current))}
          name={selected?.name ?? "your words"}
          project={project ?? null}
          refresh={() => source.wordList(project ?? null).refresh()}
          selectId={selectId}
        />
      )}
    </SettingsPageBody>
  );
}

function Terms({
  project,
  action,
  setAction,
  list: choice,
}: {
  project: string | null;
  action: TermAction | null;
  setAction: (action: TermAction | null) => void;
  /** The choice of the list. */
  list: ReactNode;
}) {
  const source = useDictationSource();
  const list = useMemo(() => source.wordList(project), [source, project]);
  const result = useSyncExternalStore(list.subscribe, list.snapshot, list.snapshot);
  const { pending, failure, finish } = useTermWrite(project);
  const [filter, setFilter] = useState("");

  const terms = result?.ok ? result.value.terms : undefined;
  const count = terms?.length ?? 0;
  const editable = useMemo(() => {
    const counts = new Map<string, number>();
    for (const { id } of terms ?? []) counts.set(id, (counts.get(id) ?? 0) + 1);
    return terms?.filter(({ id }) => counts.get(id) === 1) ?? [];
  }, [terms]);
  useLayoutEffect(() => {
    if (!terms || !action || action.kind === "add") return;
    const current = editable.find(({ id }) => id === action.entry.id);
    if (!current && terms.some(({ id }) => id === action.entry.id)) setAction(null);
    else if (current?.term !== action.entry.term) {
      if (action.kind === "delete") setAction(null);
      else if (!pending && !action.stale) setAction({ ...action, stale: true });
    }
  }, [action, editable, terms, setAction, pending]);
  return (
    <>
      <div className="flex flex-wrap items-center gap-2 px-3.5 pb-1.5">
        <div className="max-w-44 shrink-0">{choice}</div>
        <label className="flex h-8.5 min-w-40 flex-1 items-center gap-2 rounded-full bg-control px-3.5 text-ui text-muted has-focus-visible:outline-2 has-focus-visible:outline-accent">
          <Search aria-hidden className="size-3.5 shrink-0" />
          <input
            type="search"
            aria-label="Search words"
            placeholder={`Search ${count} ${count === 1 ? "word" : "words"}`}
            className="min-w-0 flex-1 bg-transparent text-primary outline-none placeholder:text-muted"
            disabled={count === 0}
            value={filter}
            onKeyDown={(event) => {
              if (
                event.key === "Escape" &&
                filter &&
                !event.nativeEvent.isComposing &&
                event.keyCode !== 229
              ) {
                event.preventDefault();
                setFilter("");
              }
            }}
            onChange={(event) => setFilter(Array.from(event.target.value).slice(0, 64).join(""))}
          />
        </label>
        {count >= wordListLimit ? (
          <Tooltip content={fullList}>
            <Button disabled focusableWhenDisabled>
              Add a word
            </Button>
          </Tooltip>
        ) : (
          <Button
            variant="primary"
            disabled={!terms}
            onClick={(event) => setAction({ kind: "add", opener: event.currentTarget })}
          >
            Add a word
          </Button>
        )}
      </div>
      {!action && failure && (
        <div role="alert" className="flex items-center gap-2 px-3.5 text-error wrap-anywhere">
          <Revealed text={failure} />
          <Button onClick={() => finish(project)}>Dismiss</Button>
        </div>
      )}
      {result === null ? (
        <p role="status" className="px-3.5">
          Loading words…
        </p>
      ) : !result.ok ? (
        <div className="px-3.5">
          <p role="alert" className="wrap-anywhere text-error">
            <Revealed
              text={
                result.failure.code === errorCode.unknownMethod
                  ? updateServer
                  : dictationMessage(result.failure.message)
              }
            />
          </p>
          <UpdateAfter failure={result.failure} updated={list.refresh} />
          <Button onClick={list.refresh}>Try again</Button>
        </div>
      ) : (
        <>
          {editable.length < count && (
            <p role="alert" className="px-3.5 py-1.5 text-error">
              Update the server to edit these words.
            </p>
          )}
          {(editable.length > 0 || !count) && (
            <Words terms={editable} filter={filter.toLowerCase()} show={setAction} />
          )}
        </>
      )}
    </>
  );
}

function Words({
  terms,
  filter,
  show,
}: {
  terms: WordListTerm[];
  filter: string;
  show: (action: TermAction) => void;
}) {
  const matches = terms.filter(({ term, heardAs }) =>
    [term, ...heardAs].some((text) => text.toLowerCase().includes(filter)),
  );
  if (!matches.length)
    return (
      <p className="px-3.5 py-1.5 text-muted">
        {terms.length ? "No word matches." : "No words yet."}
      </p>
    );
  return (
    <ul aria-label="Words">
      {matches.map((entry) => (
        <li key={entry.id} className="flex min-h-11 items-center gap-2 px-3.5 py-1.5">
          <div className="flex min-w-0 flex-1 flex-col wrap-anywhere">
            <span>
              <Revealed text={entry.term} />
            </span>
            {entry.heardAs.length > 0 && (
              <span className="text-small text-muted">
                Heard as <Revealed text={entry.heardAs.map((text) => `“${text}”`).join(", ")} />
              </span>
            )}
          </div>
          <IconButton
            label={`Edit ${entry.term}`}
            tooltip="Edit"
            icon={<Pencil />}
            onClick={(event) => show({ kind: "edit", entry, opener: event.currentTarget })}
          />
          <IconButton
            label={`Delete ${entry.term}`}
            tooltip="Delete"
            icon={<Trash2 />}
            onClick={(event) => show({ kind: "delete", entry, opener: event.currentTarget })}
          />
        </li>
      ))}
    </ul>
  );
}
