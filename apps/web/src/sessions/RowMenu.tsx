import { MoveItem } from "../session-move";
import {
  deleteSessionFeature,
  keepRunsFeature,
  manualWakeFeature,
  noFolderFeature,
  untilWoken,
  suggestNameFeature,
} from "@whaleshark/protocol";
import {
  Archive,
  ArchiveRestore,
  Clock,
  FolderPlus,
  Info,
  Link,
  ListMinus,
  ListPlus,
  Mail,
  MailOpen,
  Pencil,
  Pin,
  PinOff,
  SquareTerminal,
  Sun,
  WandSparkles,
  Trash2,
} from "lucide-react";
import type { ReactNode } from "react";
import { contextLevel, contextPercent } from "../agent-line";
import { ShareItem } from "../guests";
import { showToolsTab, toolTabIcons, type ToolTab } from "../shell";
import { openTerminals } from "../terminals";
import { cx } from "../ui/classes";
import { WorktreeItems } from "../worktrees/SessionWorktree";
import { MenuItem, MenuSeparator, MenuSubmenu } from "../ui/Menu";
import { readMark } from "./open";
import { isWithoutFolder, useSourceState, type RowAction, type SessionSource } from "./data";
import { showDetails } from "./details";
import type { Section, Session } from "./model";
import type { Outcome } from "./project-actions";
import { useTitleApiState } from "./title-api-state";
import { actAsRow } from "./open-actions";
import { hasFeature, ready } from "./ready";
import { ownerOf } from "./owner";
import { families } from "./subagents";
import { mondayAtNine, tomorrowAtNine } from "./time";

function useNameWriter(source: SessionSource, session: Session) {
  const connection = source.getConnection();
  const settings = source.getState()?.settings ?? null;
  const writer = settings?.titleWriter;
  const available =
    !!session.title && ready(connection) && hasFeature(connection, suggestNameFeature);
  const { status } = useTitleApiState(
    available && writer === "api" && settings?.titleApi
      ? { source, settings, connection }
      : undefined,
  );
  if (!available || writer === undefined) return false;
  if (writer === "api") return status?.ok && status.value.canWriteTitles;
  return source.canWriteTitles?.(writer?.agent ?? session.agent);
}

const hour = 3_600_000;

/** The times the Snooze submenu offers, worked out when an item is chosen. */
const timedChoices: ReadonlyArray<{ label: string; until: (now: number) => number }> = [
  { label: "For 1 hour", until: (now) => now + hour },
  { label: "For 3 hours", until: (now) => now + 3 * hour },
  { label: "Until tomorrow at 09:00", until: tomorrowAtNine },
  { label: "Until Monday at 09:00", until: mondayAtNine },
];

const allChoices = [...timedChoices, { label: "Until I wake it", until: () => untilWoken }];

export function snoozeChoices(source: SessionSource | undefined, sessions?: readonly Session[]) {
  if (!source) return timedChoices;
  const supported = (owner: SessionSource) => hasFeature(owner.getConnection(), manualWakeFeature);
  const manual = sessions
    ? sessions.every(({ machine }) => supported(source.forMachine?.(machine) ?? source))
    : supported(source);
  return manual ? allChoices : timedChoices;
}

export type RunAction = (action: RowAction, call: () => Promise<Outcome<void>>) => void;

/** The one list of what a person can do with a session, for its row and for its page. */
export function RowMenuItems({
  session,
  section,
  source,
  busy,
  run,
  snooze,
  onRename,
  onMakeFolder,
  onDelete,
  enter,
  places,
  invoker,
  renameKey,
  children,
}: {
  session: Session;
  section: Section;
  source: SessionSource;
  busy: boolean;
  run: RunAction;
  snooze: (until: number) => void;
  onRename: () => void;
  onMakeFolder: (target: { source: SessionSource; session: string }) => void;
  onDelete?: () => void;
  /** Opens the session, unless the menu belongs to its page. */
  enter: (onShown?: () => void) => void;
  /** More places, after those of every session. */
  places?: ReactNode;
  invoker: () => HTMLElement | null;
  renameKey?: string;
  /** The items of the page of the session. */
  children?: ReactNode;
}) {
  const { id } = session;
  const suggest = useNameWriter(source, session);
  const listed = section === "needs-you" || section === "sessions";
  const withoutFolder = isWithoutFolder(useSourceState(), session.project);
  const own = !ownerOf(session, families(useSourceState()?.sessions));
  const item = (action: RowAction, call: () => Promise<Outcome<void>>) => ({
    disabled: busy,
    onClick: () => run(action, call),
  });
  const place = (tab: ToolTab) => {
    const Icon = toolTabIcons[tab];
    return {
      icon: <Icon />,
      onClick: () => enter(() => showToolsTab(tab)),
    };
  };
  const linked = session.links
    ? session.links.pulls + session.links.issues
    : Number(session.pullRequest !== null);
  const context = contextPercent(session.context);
  return (
    <>
      {!withoutFolder && <MenuItem {...place("changes")}>Changes</MenuItem>}
      <MenuItem {...place("files")}>Files</MenuItem>
      <MenuItem
        icon={<SquareTerminal />}
        onClick={() => {
          enter();
          openTerminals();
        }}
      >
        Terminal
      </MenuItem>
      <MenuItem {...place("browser")}>Browser</MenuItem>
      {places}
      <MenuSeparator />
      {!withoutFolder && (
        <MenuItem {...place("pull-request")} icon={<Link />} end={linked || undefined}>
          Linked PRs and issues
        </MenuItem>
      )}
      <MenuItem {...place("subagents")}>Subagents</MenuItem>
      {session.automation !== undefined &&
        hasFeature(source.getConnection(), keepRunsFeature) &&
        (session.kept ? (
          <MenuItem
            icon={<ListMinus />}
            {...item("take out of the list", () => source.keep(id, false))}
          >
            Take out of the list
          </MenuItem>
        ) : (
          <MenuItem icon={<ListPlus />} {...item("keep in the list", () => source.keep(id, true))}>
            Keep in the list
          </MenuItem>
        ))}
      {listed && own ? (
        session.pinnedAt === null ? (
          <MenuItem icon={<Pin />} {...item("pin", () => source.pin(id))}>
            Pin
          </MenuItem>
        ) : (
          <MenuItem icon={<PinOff />} {...item("unpin", () => source.unpin(id))}>
            Unpin
          </MenuItem>
        )
      ) : null}
      <MenuItem icon={<Pencil />} hint={renameKey} disabled={busy} onClick={onRename}>
        Rename
      </MenuItem>
      {suggest && (
        <MenuItem icon={<WandSparkles />} disabled={busy} onClick={() => actAsRow(id, "suggest")}>
          Suggest a new name
        </MenuItem>
      )}
      {session.unread ? (
        <MenuItem icon={<MailOpen />} {...item("mark as read", () => readMark(source, session))}>
          Mark as read
        </MenuItem>
      ) : (
        <MenuItem icon={<Mail />} {...item("mark as unread", () => source.markUnread(id))}>
          Mark as unread
        </MenuItem>
      )}
      {section === "sessions" && own ? (
        <MenuSubmenu label="Snooze" icon={<Clock />} disabled={busy}>
          {snoozeChoices(source).map((choice) => (
            <MenuItem
              key={choice.label}
              disabled={busy}
              onClick={() => snooze(choice.until(Date.now()))}
            >
              {choice.label}
            </MenuItem>
          ))}
        </MenuSubmenu>
      ) : null}
      {section === "snoozed" ? (
        <MenuItem icon={<Sun />} {...item("wake", () => source.wake(id))}>
          Wake now
        </MenuItem>
      ) : null}
      {section === "sessions" || section === "snoozed" ? (
        <MenuItem icon={<Archive />} {...item("archive", () => source.archive(id))}>
          Archive
        </MenuItem>
      ) : null}
      {section === "archived" ? (
        <MenuItem icon={<ArchiveRestore />} {...item("unarchive", () => source.unarchive(id))}>
          Unarchive
        </MenuItem>
      ) : null}
      {onDelete &&
        section === "archived" &&
        session.archivedAt !== null &&
        hasFeature(source.getConnection(), deleteSessionFeature) && (
          <MenuItem icon={<Trash2 />} disabled={busy} onClick={onDelete}>
            Delete
          </MenuItem>
        )}
      <MenuSeparator />
      {children}
      <ShareItem session={session} invoker={invoker} />
      {withoutFolder ? (
        own &&
        section !== "archived" &&
        hasFeature(source.getConnection(), noFolderFeature) && (
          <MenuItem
            icon={<FolderPlus />}
            disabled={busy}
            onClick={() => onMakeFolder({ source, session: id })}
          >
            Make it a folder
          </MenuItem>
        )
      ) : (
        <WorktreeItems session={session} invoker={invoker} />
      )}
      <MoveItem session={session} invoker={invoker} busy={busy} enter={enter} />
      <MenuItem
        icon={<Info />}
        end={
          session.context &&
          context !== null && (
            <span
              className={cx(contextLevel(session.context) !== "normal" && "text-appr-badge-fg")}
            >
              Context {context}%
            </span>
          )
        }
        onClick={() => {
          enter();
          showDetails(id);
        }}
      >
        Details
      </MenuItem>
    </>
  );
}
