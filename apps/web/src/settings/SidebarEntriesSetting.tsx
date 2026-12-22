import { ArrowDown, ArrowUp } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { writeSavedSetting } from "../saved-settings/store";
import { moveSidebarEntry, useSidebarEntries, type SidebarEntryId } from "../shell/sidebar-entries";
import { sidebarEntryLooks } from "../shell/SidebarNavigation";
import { IconButton } from "../ui/IconButton";
import { Switch } from "../ui/Switch";

export function SidebarEntriesSetting() {
  const entries = useSidebarEntries();
  const list = useRef<HTMLUListElement>(null);
  const moved = useRef<string>(undefined);
  useLayoutEffect(() => {
    if (moved.current)
      list.current?.querySelector<HTMLElement>(`[data-move="${moved.current}"]`)?.focus();
    moved.current = undefined;
  }, [entries]);
  const move = (id: SidebarEntryId, by: -1 | 1) => {
    moved.current = `${id}${by}`;
    moveSidebarEntry(id, by);
  };
  return (
    <div role="group" aria-label="Entries at the top" className="flex flex-col px-3.5 py-1.5">
      <span className="text-ui font-medium">Entries at the top</span>
      <span className="text-small text-muted">
        Choose their order, and hide the ones you do not use. Sessions always stays.
      </span>
      <ul ref={list} className="mt-1 flex flex-col">
        {entries.map(({ id, shown }, index) => {
          const { name, icon: Icon } = sidebarEntryLooks[id];
          return (
            <li key={id} className="flex items-center gap-2 py-0.5">
              <Icon aria-hidden className="size-3.5 shrink-0 stroke-[1.75] text-muted" />
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <IconButton
                label={`Move ${name} up`}
                icon={<ArrowUp />}
                data-move={`${id}-1`}
                disabled={index === 0}
                focusableWhenDisabled
                onClick={() => move(id, -1)}
              />
              <IconButton
                label={`Move ${name} down`}
                icon={<ArrowDown />}
                data-move={`${id}1`}
                disabled={index === entries.length - 1}
                focusableWhenDisabled
                onClick={() => move(id, 1)}
              />
              <Switch
                aria-label={`Show ${name}`}
                checked={shown}
                onCheckedChange={(checked) => writeSavedSetting(`sidebar.${id}`, checked)}
              />
            </li>
          );
        })}
      </ul>
    </div>
  );
}
