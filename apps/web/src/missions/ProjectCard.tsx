import { missionLimits } from "@whaleshark/protocol";
import { Ellipsis, Pin } from "lucide-react";
import { memo, useId } from "react";
import { Dot, TitleField } from "../sessions";
import { cx } from "../ui/classes";
import { IconButton } from "../ui/IconButton";
import { MissionIcon } from "./Icon";
import { tintOf } from "./looks";
import { Failure } from "./rows";
import { opensProject, type ProjectHandlers } from "./use-list-acts";
import type { CardWord } from "./words";

export interface ProjectCardProps {
  id: string;
  title: string;
  icon: string;
  color: string | undefined;
  words: readonly CardWord[];
  isPinned: boolean;
  isUnread: boolean;
  isArchived: boolean;
  /** Whether it can be pinned, which needs its computer and a session of its coordinator. */
  canPin: boolean;
  isMenuOpen: boolean;
  isRenaming: boolean;
  failure: string;
  handlers: ProjectHandlers;
}

function isSame(before: ProjectCardProps, after: ProjectCardProps) {
  const { words, ...rest } = after;
  return (
    Object.entries(rest).every(([name, value]) => before[name as keyof typeof rest] === value) &&
    before.words.length === words.length &&
    before.words.every(({ text, isCall }, index) => {
      const other = words[index]!;
      return other.text === text && other.isCall === isCall;
    })
  );
}

export const ProjectCard = memo(function ProjectCard(card: ProjectCardProps) {
  const { id, title, icon, color, words, isUnread, isArchived, isRenaming, failure } = card;
  const own = useId();
  const tile = (
    <span
      className="flex size-9 shrink-0 items-center justify-center rounded-row bg-sheet text-muted"
      style={{ backgroundColor: tintOf(color) }}
    >
      <MissionIcon icon={icon} color={color} className="size-5! text-[1.1rem]" />
    </span>
  );
  const line = (
    <span id={`${own}-line`} className="block truncate text-small text-muted">
      {words.map(({ text, isCall }, index) => (
        <span key={text}>
          {index > 0 && " · "}
          <span className={isCall ? "font-medium text-appr-badge-fg" : undefined}>{text}</span>
        </span>
      ))}
    </span>
  );
  const body = "flex min-h-16 w-full min-w-0 items-center gap-3 rounded-card px-3.5 py-2.5";
  return (
    <li data-project={id} className="flex min-w-0 flex-col gap-1">
      <div
        className={cx(
          "group/card relative rounded-card bg-fill transition-colors",
          "hover:bg-fill-strong focus-within:bg-fill-strong",
          card.isMenuOpen && "bg-fill-strong",
        )}
      >
        {isRenaming ? (
          <div className={body}>
            {tile}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="-ml-1.25 flex min-w-0 items-center">
                <NameField {...card} />
              </span>
              {line}
            </span>
          </div>
        ) : (
          <button
            type="button"
            data-control="open"
            aria-labelledby={`${own}-name`}
            aria-describedby={`${own}-line${isUnread ? ` ${own}-unread` : ""}`}
            className={cx(body, "cursor-default text-left", "[@media(hover:none)]:pr-22")}
            {...opensProject(id, card.handlers)}
          >
            {tile}
            <span className="flex min-w-0 flex-1 flex-col">
              <span className="flex min-w-0 items-center gap-2">
                <span
                  id={`${own}-name`}
                  className={cx(
                    "min-w-0 flex-1 truncate text-ui",
                    isUnread ? "font-semibold" : "font-medium",
                    isArchived ? "text-muted" : "text-primary",
                  )}
                >
                  {title}
                </span>
                {isUnread && (
                  <span id={`${own}-unread`} role="img" aria-label="Something new" className="flex">
                    <Dot look="unread" />
                  </span>
                )}
              </span>
              {line}
            </span>
          </button>
        )}
        {!isRenaming && <Actions {...card} />}
      </div>
      <Failure>{failure}</Failure>
    </li>
  );
}, isSame);

function NameField({ id, title, handlers }: ProjectCardProps) {
  return (
    <TitleField
      title={title}
      id={id}
      label="Name of the project"
      limit={missionLimits.title}
      onSave={(text, expected) => handlers.giveName(id, text, expected)}
      onClose={(left) => handlers.endRename(id, left)}
    />
  );
}

function Actions({
  id,
  title,
  isPinned,
  isArchived,
  canPin,
  isMenuOpen,
  handlers,
}: ProjectCardProps) {
  return (
    <div
      className={cx(
        "absolute inset-y-0 right-0 flex items-center gap-0.5 rounded-r-card bg-inherit pr-2 pl-1",
        "[--icon-button-icon:1rem] [--icon-button-size:2rem]",
        "group-focus-within/card:opacity-100 group-hover/card:opacity-100 [@media(hover:none)]:opacity-100",
        !isMenuOpen && "opacity-0",
      )}
    >
      {!isArchived && (
        <IconButton
          data-control="pin"
          label={isPinned ? "Unpin" : "Pin"}
          icon={<Pin className={isPinned ? "fill-current" : undefined} />}
          disabled={!canPin}
          focusableWhenDisabled
          onClick={(event) => handlers.pin(id, !isPinned, event.detail === 0)}
        />
      )}
      <IconButton
        data-control="menu"
        label="Actions"
        aria-description={title}
        tooltip="Project menu"
        aria-haspopup="menu"
        aria-expanded={isMenuOpen}
        icon={<Ellipsis />}
        onClick={(event) => handlers.menu(id, { control: "menu", byKey: event.detail === 0 })}
      />
    </div>
  );
}
