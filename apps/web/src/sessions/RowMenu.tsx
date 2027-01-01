import { MoveItem } from "../session-move";
import { IntoProjectItem } from "../missions";
import {
  automaticArchiveFeature,
  deleteSessionFeature,
  keepRunsFeature,
  noFolderFeature,
} from "@whaleshark/protocol";
import {
  Archive,
  ArchiveRestore,
  Clock,
  Copy,
  FolderInput,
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
import { MenuChoice, MenuItem, MenuSeparator, MenuSubmenu } from "../ui/Menu";
import { readMark } from "./opening";
import { isWithoutFolder, useSourceState, type RowAction, type SessionSource } from "./data";
import { showDetails } from "./details";
import type { Section, Session } from "./model";
import type { Outcome } from "./project-actions";
import { useNameWriter } from "./name-writer";
import { actAsRow } from "./open-actions";
import { hasFeature } from "./ready";
import { copySessionId, canMoveFolder, waitForAgent } from "./SessionFeedback";
import { pickFolder } from "./FolderPicker";
import { ownerOf } from "./owner";
import { families } from "./subagents";
import { SnoozeItems } from "./SnoozeItems";
import type { SnoozeUntil } from "./snooze-times";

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
  pinMoves,
  children,
}: {
  session: Session;
  section: Section;
  source: SessionSource;
  busy: boolean;
  run: RunAction;
  snooze: (until: SnoozeUntil) => void;
  onRename: () => void;
  onMakeFolder: (target: { source: SessionSource; session: string }) => void;
  onDelete?: () => void;
  /** Opens the session, unless the menu belongs to its page. */
  enter: (onShown?: () => void) => void;
  /** More places, after those of every session. */
  places?: ReactNode;
  invoker: () => HTMLElement | null;
  renameKey?: string;
  pinMoves?: ReactNode;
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
      {pinMoves}
      {hasFeature(source.getConnection(), automaticArchiveFeature) && (
        <MenuSubmenu label="Automatic archive" icon={<Archive />} disabled={busy}>
          <MenuChoice
            label="Automatic archive"
            value={session.neverAutoArchive ? "never" : "computer"}
            options={[
              { value: "computer", label: "Use computer settings" },
              { value: "never", label: "Never archive automatically" },
            ]}
            onChange={(value) =>
              run("change automatic archive for", () =>
                source.setAutoArchive(id, value === "never"),
              )
            }
          />
        </MenuSubmenu>
      )}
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
          <SnoozeItems sessions={[session]} disabled={busy} snooze={snooze} />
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
      <MenuItem icon={<Copy />} onClick={() => void copySessionId({ source, session })}>
        Copy session ID
      </MenuItem>
      {children}
      <ShareItem session={session} invoker={invoker} />
      {own && canMoveFolder(session, source) && (
        <MenuItem
          icon={<FolderInput />}
          disabled={busy}
          refusal={
            waitForAgent(session) ? "Wait for the agent to finish or stop it first." : undefined
          }
          onClick={() => pickFolder({ session, source, focus: invoker })}
        >
          Move to folder…
        </MenuItem>
      )}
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
      <IntoProjectItem session={session} invoker={invoker} busy={busy} />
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
