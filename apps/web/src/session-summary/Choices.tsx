import {
  savedSettings,
  summarySections,
  type SummaryLayout,
  type SummaryRow,
  type SummarySection,
} from "@whaleshark/protocol";
import { ChevronDown, Copy, RotateCcw } from "lucide-react";
import { useState, type MouseEvent } from "react";
import { sameValue, useSavedSetting } from "../saved-settings";
import { Button } from "../ui/Button";
import { AnchoredMenu, Menu, MenuCheckboxItem, MenuItem, MenuSeparator } from "../ui/Menu";

export const sectionNames: Record<SummarySection, string> = {
  workspace: "Workspace",
  repository: "Repository",
  services: "Services",
  automation: "Automation",
  related: "Related sessions",
  agent: "Agent",
  usage: "Usage",
  activity: "Computer activity",
};
export const rowNames: Record<SummaryRow, string> = {
  computer: "Computer",
  folder: "Folder or worktree",
  files: "Open in Files",
  commands: "Folder commands",
  branch: "Branch and linked PRs",
  git: "Git actions",
  repository: "Repository",
  changes: "Changes",
  servers: "Running servers",
  automations: "Automations",
  origin: "Session origin and subagents",
  sideChat: "Side chat",
  plan: "To-do list",
  limits: "Usage limits",
  context: "Context usage",
  resources: "Processor, memory and disk usage",
};

export function knownLayout(layout: SummaryLayout) {
  return layout.flatMap((section) => {
    if (!Object.hasOwn(summarySections, section.id)) return [];
    const id = section.id as SummarySection;
    const allowed: readonly string[] = summarySections[id];
    const rows = section.rows.flatMap((row) =>
      allowed.includes(row.id) ? [{ id: row.id as SummaryRow, shown: row.shown }] : [],
    );
    return [{ id, rows }];
  });
}

const defaults = savedSettings["session.summaryLayout"].initial;

function Choices() {
  const [layout, save] = useSavedSetting("session.summaryLayout");
  const sections = knownLayout(layout);
  return (
    <>
      {sections.map((section) => (
        <div
          key={section.id}
          role="group"
          aria-label={sectionNames[section.id]}
          className="border-line not-first:border-t py-0.5 [&_[role=menuitemcheckbox]]:min-h-7 [&_[role=menuitemcheckbox]]:text-small"
        >
          {section.rows.map((row) => (
            <MenuCheckboxItem
              key={row.id}
              checked={row.shown}
              closeOnClick={false}
              onCheckedChange={(shown) =>
                save(
                  layout.map((group) =>
                    group.id !== section.id
                      ? group
                      : {
                          ...group,
                          rows: group.rows.map((entry) =>
                            entry.id === row.id ? { ...entry, shown } : entry,
                          ),
                        },
                  ),
                )
              }
            >
              {rowNames[row.id]}
            </MenuCheckboxItem>
          ))}
        </div>
      ))}
      <MenuSeparator />
      <MenuItem
        icon={<RotateCcw />}
        disabled={sameValue(sections, defaults)}
        closeOnClick={false}
        onClick={() => save(defaults)}
      >
        Restore defaults
      </MenuItem>
    </>
  );
}

export function SummaryChoices({
  labelledBy,
  empty = true,
}: {
  labelledBy?: string;
  empty?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const [layout] = useSavedSetting("session.summaryLayout");
  const rows = knownLayout(layout).flatMap((section) => section.rows);
  if (!empty && !open) return null;
  return (
    <Menu
      wide
      open={open}
      onOpenChange={setOpen}
      align="end"
      trigger={
        <Button size="small" aria-labelledby={labelledBy} icon={<ChevronDown />}>
          {labelledBy
            ? `${rows.filter((row) => row.shown).length} of ${rows.length}`
            : "Choose contents"}
        </Button>
      }
    >
      <Choices />
    </Menu>
  );
}

export function useSummaryMenu() {
  const [target, setTarget] = useState<{
    anchor: { getBoundingClientRect: () => DOMRect };
    focus: HTMLElement | null;
    copy?: string;
    label?: string;
  }>();
  const [failed, setFailed] = useState(false);
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setTarget(undefined);
    } catch {
      setFailed(true);
    }
  }
  function open(event: MouseEvent<HTMLElement>) {
    if (
      event.defaultPrevented ||
      !(event.target instanceof Element) ||
      !event.currentTarget.contains(event.target)
    )
      return;
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed && event.currentTarget.contains(selection.anchorNode))
      return;
    event.preventDefault();
    event.stopPropagation();
    const { clientX, clientY } = event;
    const data = event.target.closest<HTMLElement>("[data-summary-copy]")?.dataset;
    setFailed(false);
    setTarget({
      anchor: { getBoundingClientRect: () => new DOMRect(clientX, clientY, 0, 0) },
      focus: document.activeElement instanceof HTMLElement ? document.activeElement : null,
      copy: data?.summaryCopy,
      label: data?.copyLabel,
    });
  }
  return {
    open,
    menu: target && (
      <AnchoredMenu
        wide
        open
        anchor={target.anchor}
        onClose={() => setTarget(undefined)}
        finalFocus={() => target.focus ?? false}
      >
        {target.copy ? (
          <MenuItem icon={<Copy />} closeOnClick={false} onClick={() => void copy(target.copy!)}>
            {failed ? <span role="alert">Could not copy</span> : target.label}
          </MenuItem>
        ) : (
          <Choices />
        )}
      </AnchoredMenu>
    ),
  };
}
