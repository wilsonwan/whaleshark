import { GripVertical } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { writeSavedSetting } from "../saved-settings/store";
import { moveSidebarEntry, useSidebarEntries, type SidebarEntryId } from "../shell/sidebar-entries";
import { sidebarEntryLooks } from "../shell/SidebarNavigation";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { Switch } from "../ui/Switch";
import { SettingsRow } from "./SettingsGroup";

export function SidebarEntriesSetting() {
  const entries = useSidebarEntries();
  const list = useRef<HTMLUListElement>(null);
  const [dragged, drag] = useState<SidebarEntryId>();
  const [said, say] = useState("");
  const move = (id: SidebarEntryId, to: number) => {
    const target = entries[to];
    if (!target || target.id === id) return;
    moveSidebarEntry(id, target.id);
    say(`${sidebarEntryLooks[id].name} is now ${to + 1} of ${entries.length}.`);
  };
  const placeAt = (y: number) => {
    const rows = [...(list.current?.children ?? [])];
    const at = rows.findIndex((row) => y < row.getBoundingClientRect().bottom);
    return at === -1 ? rows.length - 1 : at;
  };
  const follow = useEffectEvent((event: PointerEvent) => {
    if (dragged) move(dragged, placeAt(event.clientY));
  });
  useEffect(() => {
    if (!dragged) return;
    const stop = () => drag(undefined);
    const listen = (event: PointerEvent) => follow(event);
    window.addEventListener("pointermove", listen);
    window.addEventListener("pointerup", stop);
    window.addEventListener("pointercancel", stop);
    return () => {
      window.removeEventListener("pointermove", listen);
      window.removeEventListener("pointerup", stop);
      window.removeEventListener("pointercancel", stop);
    };
  }, [dragged]);
  return (
    <SettingsRow
      list
      name="At the top"
      description="Drag to reorder. Switch off what you don’t use."
      control={(id) => (
        <>
          <ul
            ref={list}
            aria-labelledby={id}
            className="flex w-62 flex-col rounded-card bg-fill py-1"
          >
            {entries.map(({ id, shown }, index) => {
              const { name, icon: Icon } = sidebarEntryLooks[id];
              return (
                <li
                  key={id}
                  className={cx(
                    "flex h-8 items-center gap-2 rounded-row pr-3 pl-1.5",
                    dragged === id && "bg-control",
                    dragged && "cursor-grabbing select-none",
                  )}
                >
                  <IconButton
                    label={`Move ${name}, ${index + 1} of ${entries.length}`}
                    tooltip="Drag, or press Up or Down"
                    icon={<GripVertical />}
                    className="cursor-grab touch-none active:cursor-grabbing"
                    onKeyDown={(event) => {
                      const by = { ArrowUp: -1, ArrowDown: 1 }[event.key];
                      if (!by) return;
                      event.preventDefault();
                      move(id, index + by);
                    }}
                    onPointerDown={(event) => {
                      if (event.button === 0) drag(id);
                    }}
                  />
                  <Icon aria-hidden className="size-4 shrink-0 stroke-[1.75] text-muted" />
                  <span className="min-w-0 flex-1 truncate">{name}</span>
                  <Switch
                    aria-label={`Show ${name}`}
                    checked={shown}
                    onCheckedChange={(checked) => writeSavedSetting(`sidebar.${id}`, checked)}
                  />
                </li>
              );
            })}
          </ul>
          <span role="status" className="sr-only">
            {said}
          </span>
        </>
      )}
    />
  );
}
