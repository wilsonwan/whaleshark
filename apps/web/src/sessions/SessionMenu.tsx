import { startAnewFeature } from "@whaleshark/protocol";
import { RefreshCw, Ellipsis, MessagesSquare, PanelRight, RotateCw } from "lucide-react";
import { useState, useRef, type ReactNode } from "react";
import { useSavedSetting } from "../saved-settings";
import { commandById, runCommand } from "../commands/registry";
import { sessionDraft } from "../composer";
import { currentView, useHistory } from "../history/history";
import { panesInMenu, useLayout } from "../layout";
import { sideChatField } from "../side-chat";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { Dialog, DialogClose } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { useSessionActions } from "../worktrees";
import { switchBlock } from "./agent-switch";
import { hasFeature, ready } from "./ready";
import { useSource, useSourceState } from "./data";
import { headerRename, renameInHeader } from "./header-rename";
import { useMinuteClock } from "./minute-clock";
import { sectionOf } from "./model";
import { actAsRow, showingFailure } from "./open-actions";
import { useMakeFolder } from "./MakeFolder";
import { RowMenuItems } from "./RowMenu";
import { folderPickerOpen, restartAction, restartAgent, useAgentRestarts } from "./SessionFeedback";

/**
  The menu in the header of a session: what its row in the sidebar offers, and `children`, the
  items of its page.
*/
export function SessionMenu({ children }: { children?: ReactNode }) {
  useSavedSetting("keyboard.shortcuts");
  const makeFolder = useMakeFolder();
  const root = useSource();
  const [anew, setAnew] = useState<{ id: string; agent: string }>();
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
  const source = (session && root.forMachine?.(session.machine)) ?? root;
  useAgentRestarts(source);
  if (!session) return null;
  const { id, agent } = session;
  const connection = source.getConnection();
  const restart = restartAction({ source, session });
  const canStart =
    ready(connection) && hasFeature(connection, startAnewFeature) && !switchBlock(session, true);
  const sideChat = commandById("session.sideChat");
  const toolsPane = commandById("layout.tools");
  return (
    <>
      {makeFolder.dialog}
      <Menu
        finalFocus={() => {
          const field = toSideChat.current ? sideChatField() : null;
          const opened = toPane.current;
          toSideChat.current = false;
          toPane.current = false;
          if (
            folderPickerOpen() ||
            document.activeElement?.closest('[role="dialog"], [data-conversation-find]') ||
            opened ||
            headerRename() === id
          )
            return false;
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
          onMakeFolder={makeFolder.show}
          session={session}
          section={sectionOf(session, now)}
          source={source}
          busy={rows.busy.has(id)}
          invoker={() => button.current}
          run={(action, call) => {
            if (action === "archive" || action === "wake" || action === "unarchive")
              actAsRow(id, action);
            else if (action === "pin" || action === "unpin") actAsRow(id, "pin");
            else void rows.run(session, action, showingFailure(call));
          }}
          snooze={(until) => actAsRow(id, "snooze", until, button.current)}
          onRename={() => renameInHeader(id)}
          enter={(onShown) => onShown?.()}
          places={
            panesInMenu(window) && (
              <MenuItem
                icon={<PanelRight />}
                hint={toolsPane.shortcut}
                onClick={() => {
                  toPane.current = true;
                  runCommand(toolsPane);
                }}
              >
                Tools pane
              </MenuItem>
            )
          }
        >
          {children}
          {restart && (
            <MenuItem
              icon={<RotateCw />}
              refusal={restart.refusal}
              onClick={() => void restartAgent({ source, session })}
            >
              Restart agent
            </MenuItem>
          )}
          {canStart && (
            <MenuItem icon={<RefreshCw />} onClick={() => setAnew({ id, agent })}>
              Start the agent anew
            </MenuItem>
          )}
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
      {anew?.id === id && anew.agent === agent && (
        <StartAnew
          enabled={canStart}
          close={() => setAnew(undefined)}
          start={async (summary) => {
            const draft = sessionDraft(source, id);
            const result = await source.switchAgent(id, agent, summary);
            if (!result.ok) return result.failure.message;
            if (draft.read().replaces) draft.update({ replaces: undefined, failure: null });
            return undefined;
          }}
          button={button}
        />
      )}
    </>
  );
}

function StartAnew({
  enabled,
  close,
  start,
  button,
}: {
  enabled: boolean;
  close: () => void;
  start: (summary: boolean) => Promise<string | undefined>;
  button: React.RefObject<HTMLButtonElement | null>;
}) {
  const [summary, setSummary] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  async function submit() {
    setBusy(true);
    const failure = await start(summary);
    if (!failure) close();
    else {
      setBusy(false);
      setError(failure);
    }
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) close();
      }}
      finalFocus={button}
      title="Start the agent anew"
      description="Earlier messages stay here. The agent starts fresh with your next message."
      footer={
        <>
          <DialogClose>
            <Button disabled={busy}>Cancel</Button>
          </DialogClose>
          <Button variant="primary" disabled={busy || !enabled} onClick={() => void submit()}>
            Start anew
          </Button>
        </>
      }
    >
      <Checkbox
        label="Give it a summary"
        checked={summary}
        disabled={busy}
        onCheckedChange={setSummary}
      />
      {error && (
        <p role="alert" className="text-error">
          {error}
        </p>
      )}
    </Dialog>
  );
}
