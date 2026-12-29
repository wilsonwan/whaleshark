import { writeSavedSetting } from "../saved-settings";
import { moveSidebarEntry, useSidebarEntries } from "../shell/sidebar-entries";
import { sidebarEntryLooks } from "../shell/SidebarNavigation";
import { cx } from "../ui/classes";
import { Switch } from "../ui/Switch";
import { useMoving } from "./moving";
import { SettingsRow } from "./SettingsGroup";

export function SidebarEntriesSetting() {
  const entries = useSidebarEntries().map((entry) => ({
    ...entry,
    ...sidebarEntryLooks[entry.id],
  }));
  const { list, dragged, said, grip } = useMoving(entries, moveSidebarEntry);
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
            {entries.map((entry, index) => {
              const { id, name, shown, icon: Icon } = entry;
              return (
                <li
                  key={id}
                  className={cx(
                    "flex h-8 items-center gap-2 rounded-row pr-3 pl-1.5",
                    dragged === id && "bg-control",
                    dragged && "cursor-grabbing select-none",
                  )}
                >
                  {grip(entry, index)}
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
