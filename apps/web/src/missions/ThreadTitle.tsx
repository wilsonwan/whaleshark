import { useLayoutEffect, useRef } from "react";
import { TitleField } from "../sessions";
import { Revealed } from "../ui/Revealed";
import { Tooltip } from "../ui/Tooltip";
import { rename } from "./thread-acts";
import {
  canName,
  isArchivedProject,
  isAway,
  type ThreadDesk,
  useOnDesk,
  useOnStore,
  useThreadOf,
} from "./thread-desk";

/** Whether the open thread can get another name now. */
function useCanRename(desk: ThreadDesk | undefined, id: string) {
  const { thread, session } = useThreadOf(desk, id);
  const isBusy = useOnDesk(desk, ({ busy }) => busy.has(id)) ?? false;
  const isPossible = useOnStore(
    desk,
    (now) => canName(now) && !isAway(now) && !isArchivedProject(now),
  );
  return !!isPossible && !isBusy && !!session && !!thread && thread.state !== "archived";
}

/** The name of the open thread. A press on it turns it into a field. */
export function ThreadTitle({
  desk,
  id,
  title,
}: {
  desk: ThreadDesk | undefined;
  id: string;
  title: string;
}) {
  const canRename = useCanRename(desk, id);
  const isRenaming =
    useOnDesk(desk, ({ renaming }) => renaming?.at === "bar" && renaming.thread === id) ?? false;
  const name = useRef<HTMLButtonElement>(null);
  const isReturning = useRef(false);
  useLayoutEffect(() => {
    if (isRenaming || !isReturning.current) return;
    isReturning.current = false;
    name.current?.focus();
  }, [isRenaming]);
  useLayoutEffect(
    () => () => {
      if (desk?.read().renaming?.at === "bar") desk.change({ renaming: undefined });
    },
    [desk, id],
  );
  const words = (
    <bdi>
      <Revealed text={title} />
    </bdi>
  );
  if (desk && isRenaming)
    return (
      <div className="flex min-w-0 flex-1 px-1">
        <TitleField
          title={desk.board.thread(id)?.title ?? title}
          id={id}
          label="Name of the thread"
          onSave={(text, expected) => rename(desk, id, text, expected)}
          onClose={(left) => {
            isReturning.current = !left;
            desk.change({ renaming: undefined });
          }}
        />
      </div>
    );
  return (
    <h2 title={title} className="flex min-w-0 flex-1 text-ui font-semibold">
      {desk && canRename ? (
        <Tooltip content="Rename">
          <button
            ref={name}
            type="button"
            aria-label={title}
            aria-description="Rename"
            className="min-w-0 truncate rounded-mark px-1 text-left hover:bg-hover"
            onClick={() => desk.change({ renaming: { thread: id, at: "bar" } })}
          >
            {words}
          </button>
        </Tooltip>
      ) : (
        <span className="min-w-0 truncate px-1">{words}</span>
      )}
    </h2>
  );
}
