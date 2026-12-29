import { missionIndexFile } from "@whaleshark/protocol";
import { ChevronRight } from "lucide-react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { agoText, useMinuteClock, type MissionDetail } from "../../sessions";
import { Button } from "../../ui/Button";
import { Failure } from "../rows";
import { useSettings } from "./context";
import { isConflict, wordsOf } from "./saving";

type File = MissionDetail["files"][number];

export const fileTitle = (name: string) =>
  name === missionIndexFile ? "Overview" : name.replace(/\.md$/, "").replaceAll("-", " ");

/** The files of the memory, the overview first. One that was removed can come back until this is left. */
export function MemoryFiles() {
  const { project, detail, locked, openFile, lastFile } = useSettings();
  const { store, id } = project;
  const { keepsFiles } = useSyncExternalStore(store.subscribe, store.missions);
  const now = useMinuteClock();
  const [removed, setRemoved] = useState<readonly { file: File; text: string }[]>([]);
  const [failure, setFailure] = useState<{ name: string; text: string }>();
  const [busy, setBusy] = useState<string>();
  const list = useRef<HTMLUListElement>(null);
  const focusNext = useRef<string>(undefined);
  const buttonOf = (name: string) =>
    [...(list.current?.querySelectorAll<HTMLElement>("[data-file]") ?? [])].find(
      (row) => row.dataset.file === name,
    );
  useLayoutEffect(() => {
    if (lastFile.current === undefined) return;
    buttonOf(lastFile.current)?.focus();
    lastFile.current = undefined;
  }, [lastFile]);
  useLayoutEffect(() => {
    if (focusNext.current === undefined) return;
    const target = buttonOf(focusNext.current);
    if (!target) return;
    focusNext.current = undefined;
    target.focus();
  });

  async function run(name: string, work: () => Promise<void>) {
    if (busy !== undefined) return;
    setBusy(name);
    setFailure(undefined);
    try {
      await work();
    } catch (problem) {
      setFailure({ name, text: wordsOf(problem) });
    } finally {
      setBusy(undefined);
    }
  }
  const remove = (file: File) =>
    run(file.name, async () => {
      const { name } = file;
      const { text, updatedAt } = await store.call("missions.readFile", { id, name });
      await store.call("missions.writeFile", { id, name, text: null, ifUpdatedAt: updatedAt });
      focusNext.current = name;
      setRemoved((before) => [...before.filter((one) => one.file.name !== name), { file, text }]);
    });
  const undo = (name: string, text: string) =>
    run(name, async () => {
      try {
        await store.call("missions.writeFile", { id, name, text, ifUpdatedAt: null });
      } catch (problem) {
        if (!isConflict(problem)) throw problem;
        throw new Error("There is a new file with this name, so the old one stays removed.");
      }
      focusNext.current = name;
      setRemoved((before) => before.filter((one) => one.file.name !== name));
    });

  const gone = new Map(removed.map((one) => [one.file.name, one]));
  const rows = [
    ...detail.files
      .filter(({ name, updatedAt }) => gone.get(name)?.file.updatedAt !== updatedAt)
      .map((file) => ({ file, old: undefined })),
    ...removed.map((old) => ({ file: old.file, old })),
  ].sort(
    ({ file: { name: a } }, { file: { name: b } }) =>
      Number(b === missionIndexFile) - Number(a === missionIndexFile) || a.localeCompare(b),
  );
  if (!rows.length)
    return (
      <p className="text-small text-muted">
        Nothing yet. The coordinator writes down here what it should not forget.
      </p>
    );
  return (
    <ul ref={list} className="-mx-2 flex flex-col">
      {rows.map(({ file, old }) => {
        const { name, updatedAt } = file;
        const title = fileTitle(name);
        return (
          <li key={old ? `removed ${name}` : name} className="flex min-w-0 flex-col">
            <div className="flex min-h-9 min-w-0 items-center gap-2 rounded-row pr-1 hover:bg-hover">
              {old ? (
                <>
                  <span className="min-w-0 flex-1 truncate px-2 text-muted line-through">
                    {title}
                  </span>
                  <span role="status" className="shrink-0 text-small text-muted">
                    Removed
                  </span>
                  <Button
                    size="small"
                    data-file={name}
                    aria-label={`Undo, ${title}`}
                    disabled={locked !== undefined || busy !== undefined}
                    focusableWhenDisabled
                    onClick={() => void undo(name, old.text)}
                  >
                    Undo
                  </Button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    data-file={name}
                    className="flex min-h-9 min-w-0 flex-1 items-center gap-2 rounded-row px-2 text-left"
                    onClick={() => openFile(name)}
                  >
                    <span className="min-w-0 truncate">{title}</span>
                    <span className="shrink-0 text-small text-muted">
                      {agoText(updatedAt, now)}
                    </span>
                    <ChevronRight aria-hidden className="ms-auto size-3.5 shrink-0 text-muted" />
                  </button>
                  {keepsFiles && name !== missionIndexFile && (
                    <Button
                      size="small"
                      variant="quiet"
                      aria-label={`Remove ${title}`}
                      disabled={locked !== undefined || busy !== undefined}
                      focusableWhenDisabled
                      onClick={() => void remove(file)}
                    >
                      Remove
                    </Button>
                  )}
                </>
              )}
            </div>
            {failure?.name === name && (old || !gone.has(name)) && (
              <div className="px-2">
                <Failure>{failure.text}</Failure>
              </div>
            )}
          </li>
        );
      })}
    </ul>
  );
}
