import { Ellipsis, MessagesSquare, PanelBottom, PanelRight, Workflow } from "lucide-react";
import { useRef, type ReactNode } from "react";
import { commandById, runCommand } from "../commands/registry";
import { currentView, useHistory } from "../history/history";
import { panesInMenu, useLayout } from "../layout";
import { sideChatField } from "../side-chat";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { useSessionActions } from "../worktrees";
import { useSource, useSourceState } from "./data";
import { headerRename, renameInHeader } from "./header-rename";
import { useMinuteClock } from "./minute-clock";
import { sectionOf } from "./model";
import { actAsRow, showingFailure } from "./open-actions";
import { RowMenuItems } from "./RowMenu";

/**
  The menu in the header of a session: what its row in the sidebar offers, and `children`, the
  items of its page.
*/
export function SessionMenu({ children }: { children?: ReactNode }) {
  const root = useSource();
  const state = useSourceState();
  const view = currentView(useHistory());
  const { rows } = useSessionActions();
  const now = useMinuteClock();
  const button = useRef<HTMLButtonElement>(null);
  const toSideChat = useRef(false);
  const toPane = useRef(false);
  const { window } = useLayout();
  const session =
    view.kind === "session" ? state?.sessions.find((row) => row.id === view.id) : undefined;
  if (!session) return null;
  const { id } = session;
  const sideChat = commandById("session.sideChat");
  const pane = (id: string, label: string, icon: ReactNode) => {
    const command = commandById(id);
    return (
      <MenuItem
        icon={icon}
        hint={command.shortcut}
        onClick={() => {
          toPane.current = true;
          runCommand(command);
        }}
      >
        {label}
      </MenuItem>
    );
  };
  return (
    <Menu
      finalFocus={() => {
        const field = toSideChat.current ? sideChatField() : null;
        const opened = toPane.current;
        toSideChat.current = false;
        toPane.current = false;
        if (opened || headerRename() === id) return false;
        return field ?? button.current ?? true;
      }}
      trigger={
        <IconButton
          ref={button}
          data-session-menu=""
          label="Session menu"
          icon={<Ellipsis />}
          className="order-3"
        />
      }
    >
      <RowMenuItems
        session={session}
        section={sectionOf(session, now)}
        source={root.forMachine?.(session.machine) ?? root}
        busy={rows.busy.has(id)}
        invoker={() => button.current}
        run={(action, call) => {
          if (action === "archive") actAsRow(id, "archive");
          else if (action === "pin" || action === "unpin") actAsRow(id, "pin");
          else void rows.run(session, action, showingFailure(call));
        }}
        snooze={(until) => actAsRow(id, "snooze", until)}
        onRename={() => renameInHeader(id)}
      >
        {children}
        {panesInMenu(window) && (
          <>
            {pane("layout.bottom", "Bottom pane", <PanelBottom />)}
            {pane("layout.tools", "Tools pane", <PanelRight />)}
          </>
        )}
        <MenuItem icon={<Workflow />} onClick={() => runCommand(commandById("session.subagents"))}>
          Show subagents
        </MenuItem>
        {sideChat.available() && (
          <MenuItem
            icon={<MessagesSquare />}
            hint={sideChat.shortcut}
            onClick={() => {
              toSideChat.current = true;
              runCommand(sideChat);
            }}
          >
            Side chat
          </MenuItem>
        )}
      </RowMenuItems>
    </Menu>
  );
}
