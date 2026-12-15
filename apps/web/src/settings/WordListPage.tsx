import { errorCode, wordListLimit, type WordListTerm } from "@whaleshark/protocol";
import { Pencil, Trash2 } from "lucide-react";
import { useId, useMemo, useState, useSyncExternalStore } from "react";
import { dictationMessage, unavailableLines } from "../dictation/display";
import { useDictation, useDictationSource } from "../dictation/source";
import { nameInSentence } from "../machines/sentence";
import { useConnection, useSource, useSourceState } from "../sessions/data";
import { splitId } from "../sessions/whole-id";
import { openWordList, useOverlays } from "../shell/overlays";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Revealed } from "../ui/Revealed";
import { ScrollArea } from "../ui/ScrollArea";
import { Select } from "../ui/SearchSelect";
import { Tooltip } from "../ui/Tooltip";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";
import { useTermWrite, TermDialog, type TermAction, fullList, updateServer } from "./TermDialog";

export function WordListPage() {
  const status = useDictation();
  const source = useDictationSource();
  const directory = useSource();
  const state = useSourceState();
  const connection = useConnection();
  const { wordList } = useOverlays();
  const machine = wordList?.machine ?? state?.filter ?? "local";
  const name = nameInSentence({
    id: machine,
    name:
      state?.machines.find((row) => row.id === machine)?.name ??
      (connection.source === "server" ? connection.machine : null) ??
      "this machine",
  });
  const chosen = wordList?.route === directory.routeKey ? wordList?.project : null;
  const projects = state?.projects.filter((project) => project.machine === machine) ?? [];
  const selected = projects.find((project) => project.id === chosen);
  const project = selected && directory.forMachine ? splitId(selected.id)?.id : selected?.id;
  const selectId = useId();
  return (
    <SettingsPageBody>
      {source.sample && (
        <p className="text-small text-muted">
          This page shows sample data. It is not connected to a machine.
        </p>
      )}
      {status.status === "unavailable" ? (
        <p role="status">{unavailableLines[status.reason]}</p>
      ) : (
        <>
          <SettingsGroup title="Lists">
            <SettingsRow
              name="Word list"
              control={(id) => (
                <Select
                  id={selectId}
                  aria-labelledby={id}
                  className="max-w-60"
                  items={[
                    { value: "", label: "Personal" },
                    ...projects.map(({ id, name }) => ({ value: id, label: name })),
                  ]}
                  value={selected?.id ?? ""}
                  onValueChange={(id) => openWordList(machine, id || null, directory.routeKey)}
                />
              )}
            />
            <p className="px-3.5 py-2 text-small text-muted">
              Personal terms are used in every dictation on <Revealed text={name} />. A project's
              terms are used when you dictate in that project, and come first.
            </p>
          </SettingsGroup>
          <Terms
            key={selected?.id ?? ""}
            project={project ?? null}
            name={selected?.name ?? "Personal"}
            selectId={selectId}
          />
        </>
      )}
    </SettingsPageBody>
  );
}

function Terms({
  project,
  name,
  selectId,
}: {
  project: string | null;
  name: string;
  selectId: string;
}) {
  const source = useDictationSource();
  const list = useMemo(() => source.wordList(project), [source, project]);
  const result = useSyncExternalStore(list.subscribe, list.snapshot, list.snapshot);
  const { failure, finish } = useTermWrite(project);
  const [filter, setFilter] = useState("");
  const [action, setAction] = useState<TermAction | null>(null);

  return (
    <>
      {!action && failure && (
        <div role="alert" className="flex items-center gap-2 text-error wrap-anywhere">
          <Revealed text={failure} />
          <Button onClick={() => finish(project)}>Dismiss</Button>
        </div>
      )}
      {result === null ? (
        <p role="status">Loading word list…</p>
      ) : !result.ok ? (
        <div>
          <p role="alert" className="wrap-anywhere text-error">
            <Revealed
              text={
                result.failure.code === errorCode.unknownMethod
                  ? updateServer
                  : dictationMessage(result.failure.message)
              }
            />
          </p>
          <Button onClick={list.refresh}>Try again</Button>
        </div>
      ) : (
        <SettingsGroup title="Terms">
          <div className="flex items-center gap-3 p-3 text-small">
            <span className="min-w-0 truncate">
              <Revealed text={name} /> ({result.value.terms.length} of {wordListLimit})
            </span>
            {result.value.terms.length > 0 && (
              <Input
                aria-label="Filter terms"
                className="flex-1"
                placeholder="Filter terms"
                value={filter}
                onChange={(event) =>
                  setFilter(Array.from(event.target.value).slice(0, 64).join(""))
                }
              />
            )}
            {result.value.terms.length >= wordListLimit ? (
              <Tooltip content={fullList}>
                <Button disabled focusableWhenDisabled>
                  Add term
                </Button>
              </Tooltip>
            ) : (
              <Button
                variant="primary"
                onClick={(event) => setAction({ kind: "add", opener: event.currentTarget })}
              >
                Add term
              </Button>
            )}
          </div>
          {result.value.terms.length === 0 ? null : (
            <TermTable terms={result.value.terms} filter={filter.toLowerCase()} show={setAction} />
          )}
        </SettingsGroup>
      )}
      {action && (
        <TermDialog
          action={action}
          close={() => setAction((current) => (current === action ? null : current))}
          name={name}
          project={project}
          refresh={list.refresh}
          selectId={selectId}
        />
      )}
    </>
  );
}

function TermTable({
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
  if (!matches.length) return <p className="p-3">No matching terms.</p>;
  return (
    <ScrollArea className="max-h-[50vh]">
      <table className="w-full table-fixed text-left text-small wrap-anywhere">
        <thead>
          <tr>
            <th className="p-3">Term</th>
            <th className="p-3">Heard as</th>
            <th className="w-24 p-3">Actions</th>
          </tr>
        </thead>
        <tbody className="">
          {matches.map((entry) => (
            <tr className="action-row" key={entry.id}>
              <td className="p-3">
                <Revealed text={entry.term} />
              </td>
              <td className="p-3">
                {entry.heardAs.length === 0
                  ? "None"
                  : entry.heardAs.map((text, index) => (
                      <div key={index}>
                        <Revealed text={text} />
                      </div>
                    ))}
              </td>
              <td className="p-3">
                <IconButton
                  className="row-action"
                  label={`Edit ${entry.term}`}
                  tooltip="Edit"
                  icon={<Pencil />}
                  onClick={(event) => show({ kind: "edit", entry, opener: event.currentTarget })}
                />
                <IconButton
                  className="row-action"
                  label={`Delete ${entry.term}`}
                  tooltip="Delete"
                  icon={<Trash2 />}
                  onClick={(event) => show({ kind: "delete", entry, opener: event.currentTarget })}
                />
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </ScrollArea>
  );
}
