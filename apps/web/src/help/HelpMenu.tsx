import {
  BookOpen,
  CircleHelp,
  Compass,
  Download,
  Keyboard,
  MessageSquareWarning,
  RotateCw,
  Sparkles,
} from "lucide-react";
import { useCallback, useEffect, useId, useState, type ReactNode } from "react";
import { commands } from "../commands/registry";
import { shortcutGroups } from "../commands/groups";
import { useDesktop } from "../connection/ServerSetup";
import type { Desktop } from "../desktop/desktop";
import { useAgentList, useListAgentsWhenShown } from "../new-session/agents";
import {
  SourceProvider,
  useConnection,
  useSource,
  useSourceState,
  type ConnectionStatus,
} from "../sessions/data";
import { openSettings } from "../shell/overlays";
import { openGettingStarted } from "../start/progress";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { KeyHint } from "../ui/KeyHint";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { Switch } from "../ui/Switch";
import { canCheck, check, useUpdate } from "../update/current";
import { closeHelp, openHelp, useHelpDialog } from "./dialogs";
import { markNotesRead, useNotesUnread } from "./notes";
import { detailsText, issueLink, repository, reportText, type ReportFacts } from "./report";

const documentation = repository + "#readme";
const releases = repository + "/releases";

function openPage(url: string) {
  window.open(url, "_blank", "noopener,noreferrer");
}

function systemName(desktop: Desktop) {
  if (desktop.platform === "windows") return "Windows";
  if (desktop.platform === "linux") return "Linux";
  return "Browser";
}

function versionLine(desktop: Desktop) {
  return "Whaleshark " + (desktop.app?.version ?? "browser build");
}

function serverLine(status: ConnectionStatus, place: number) {
  const name = `connection ${place}`;
  if (status.source === "sample") return `${name}: sample data`;
  return status.live && status.state.state === "connected"
    ? `${name}: server ${status.state.server.version || "version unknown"}`
    : `${name}: Not connected`;
}

export function HelpMenu() {
  const desktop = useDesktop();
  const state = useUpdate();
  const version = desktop.app?.version;
  const unread = useNotesUnread(version);
  const [copied, setCopied] = useState(false);
  const shortcuts = commands.find((command) => command.id === "help.shortcuts")?.shortcut;
  return (
    <span className="relative inline-flex">
      <Menu
        align="end"
        onOpenChange={() => setCopied(false)}
        trigger={
          <IconButton label={unread ? "Help, new release notes" : "Help"} icon={<CircleHelp />} />
        }
      >
        <MenuItem icon={<Compass />} onClick={openGettingStarted}>
          Getting started
        </MenuItem>
        <MenuItem icon={<Keyboard />} hint={shortcuts} onClick={() => openHelp("shortcuts")}>
          Keyboard shortcuts
        </MenuItem>
        <MenuItem icon={<Sparkles />} onClick={() => openHelp("notes")}>
          <span className="flex items-center gap-2">
            What's new
            {unread && <Badge variant="accent">New</Badge>}
          </span>
        </MenuItem>
        <MenuItem icon={<BookOpen />} onClick={() => openPage(documentation)}>
          Documentation
        </MenuItem>
        <MenuSeparator />
        <MenuItem icon={<MessageSquareWarning />} onClick={() => openHelp("report")}>
          Report a problem…
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          icon={<Download />}
          disabled={!!desktop.update && !canCheck(state)}
          onClick={() => {
            if (!desktop.update) {
              openPage(releases);
              return;
            }
            check();
            openSettings("about");
          }}
        >
          Check for updates
        </MenuItem>
        <MenuItem
          icon={<RotateCw />}
          onClick={() => {
            if (desktop.window?.restart) desktop.window.restart();
            else window.location.reload();
          }}
        >
          Restart
        </MenuItem>
        <MenuSeparator />
        <MenuItem
          closeOnClick={false}
          aria-label={copied ? "Copied" : versionLine(desktop) + ", copy version and system"}
          onClick={() =>
            void navigator.clipboard
              ?.writeText(`${versionLine(desktop)} · ${systemName(desktop)}`)
              .then(
                () => setCopied(true),
                () => undefined,
              )
          }
        >
          <span className="text-meta text-muted">{copied ? "Copied" : versionLine(desktop)}</span>
        </MenuItem>
      </Menu>
      {unread && (
        <span
          aria-hidden
          className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-accent"
        />
      )}
    </span>
  );
}

function ShortcutsSheet() {
  const [query, setQuery] = useState("");
  const groups = shortcutGroups(commands, query);
  return (
    <Dialog
      open
      size="sheet"
      title="Keyboard shortcuts"
      onOpenChange={(open) => !open && closeHelp()}
    >
      <input
        type="search"
        aria-label="Search shortcuts"
        placeholder="Search shortcuts"
        className="h-8 rounded-md border border-line bg-surface px-2 outline-none focus:border-accent"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="grid gap-x-8 gap-y-4 min-[700px]:grid-cols-2">
        {groups.map((group) => (
          <section key={group.name} aria-label={group.name} className="flex flex-col gap-1">
            <h3 className="text-meta font-medium text-muted uppercase">{group.name}</h3>
            {group.commands.map((command) => (
              <p key={command.id} className="flex items-center justify-between gap-3 py-0.5">
                <span>{command.title}</span>
                <KeyHint>{command.shortcut}</KeyHint>
              </p>
            ))}
          </section>
        ))}
      </div>
      {!groups.length && <p className="text-muted">No shortcut matches “{query.trim()}”.</p>}
      <p>
        <button
          type="button"
          className="text-accent underline underline-offset-2"
          onClick={() => {
            closeHelp();
            openSettings("shortcuts");
          }}
        >
          All shortcuts in Settings
        </button>
      </p>
    </Dialog>
  );
}

function WhatsNew() {
  const { app } = useDesktop();
  const version = app?.version;
  useEffect(() => {
    if (version) markNotesRead(version);
  }, [version]);
  return (
    <Dialog
      open
      title={version ? `What's new in ${version}` : "What's new"}
      onOpenChange={(open) => !open && closeHelp()}
    >
      <p>Release notes could not be loaded in the app.</p>
      <p>
        <Button onClick={() => openPage(version ? `${releases}/tag/v${version}` : releases)}>
          Open the release page
        </Button>
      </p>
    </Dialog>
  );
}

function AgentFacts({
  place,
  found,
}: {
  place: number;
  found: (place: number, lines: string[]) => void;
}) {
  const source = useSource();
  useListAgentsWhenShown(source, "report");
  const { list } = useAgentList(source);
  const agents = list.status === "listed" ? list.agents : null;
  useEffect(() => {
    if (agents)
      found(
        place,
        agents.map((agent) => `${agent.name} ${agent.version ?? "(version unknown)"}`),
      );
  }, [agents, found, place]);
  return null;
}

function useFacts(): [ReportFacts, ReactNode] {
  const desktop = useDesktop();
  const root = useSource();
  const own = useConnection();
  const machines = useSourceState()?.machines;
  const statuses = machines?.length ? machines.map((machine) => machine.connection) : [own];
  const [agents, setAgents] = useState<ReadonlyMap<number, string[]>>(new Map());
  const found = useCallback(
    (place: number, lines: string[]) =>
      setAgents((known) =>
        JSON.stringify(known.get(place)) === JSON.stringify(lines)
          ? known
          : new Map(known).set(place, lines),
      ),
    [],
  );
  const listers =
    machines?.length && root.forMachine ? (
      machines.map((machine, index) => (
        <SourceProvider key={machine.id} source={root.forMachine!(machine.id)}>
          <AgentFacts place={index + 1} found={found} />
        </SourceProvider>
      ))
    ) : (
      <AgentFacts place={1} found={found} />
    );
  const facts: ReportFacts = {
    app: desktop.app?.version ?? "browser build",
    system: systemName(desktop) + (desktop.platform ? "" : ` (${navigator.userAgent})`),
    connections: statuses.map((status, index) => serverLine(status, index + 1)),
    agents: [...agents]
      .sort(([a], [b]) => a - b)
      .flatMap(([place, lines]) => lines.map((line) => `connection ${place}: ${line}`)),
  };
  return [facts, listers];
}

function ReportProblem() {
  const [happened, setHappened] = useState("");
  const [expected, setExpected] = useState("");
  const [include, setInclude] = useState(true);
  const [showing, show] = useState(false);
  const [notice, setNotice] = useState("");
  const [missing, setMissing] = useState(false);
  const [facts, listers] = useFacts();
  const preview = useId();
  const report = { happened, expected, facts: include ? facts : null };
  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }
  function ready() {
    setMissing(!happened.trim());
    return !!happened.trim();
  }
  async function copyReport() {
    if (!ready()) return;
    setNotice(
      (await copy(reportText(report)))
        ? "The report is on the clipboard."
        : "Could not copy the report.",
    );
  }
  async function openIssue() {
    if (!ready()) return;
    const { url, clipboard } = issueLink(report);
    if (clipboard !== null && !(await copy(clipboard))) {
      setNotice("The report is too long for a link and could not be copied.");
      return;
    }
    setNotice(
      clipboard !== null
        ? "Part of the report is on the clipboard: paste it into the issue. The issue page is public."
        : "The issue page opened in your browser. It is public once you submit it.",
    );
    openPage(url);
  }
  return (
    <Dialog
      open
      size="large"
      title="Report a problem"
      onOpenChange={(open) => !open && closeHelp()}
      footer={
        <>
          <Button onClick={() => void copyReport()}>Copy report</Button>
          <Button variant="primary" onClick={() => void openIssue()}>
            Open on GitHub
          </Button>
        </>
      }
    >
      {listers}
      <p className="text-small text-muted">
        Nothing is sent by the app. Open on GitHub fills in a new public issue in your browser, and
        nothing leaves this computer until you submit it there.
      </p>
      <label className="flex flex-col gap-1.5 text-small font-medium">
        What happened
        <textarea
          required
          aria-invalid={missing}
          rows={4}
          className="rounded-lg border border-line bg-surface p-2 font-normal"
          value={happened}
          onChange={(event) => setHappened(event.target.value)}
        />
      </label>
      {missing && (
        <p role="alert" className="text-small text-error">
          Say what happened.
        </p>
      )}
      <label className="flex flex-col gap-1.5 text-small font-medium">
        What you expected (optional)
        <textarea
          rows={3}
          className="rounded-lg border border-line bg-surface p-2 font-normal"
          value={expected}
          onChange={(event) => setExpected(event.target.value)}
        />
      </label>
      <div className="flex flex-wrap items-center gap-3">
        <Switch label="Include details" checked={include} onCheckedChange={setInclude} />
        {include && (
          <button
            type="button"
            aria-expanded={showing}
            aria-controls={preview}
            className="text-small text-accent underline underline-offset-2"
            onClick={() => show(!showing)}
          >
            {showing ? "Hide details" : "Show details"}
          </button>
        )}
      </div>
      {include && showing && (
        <pre
          id={preview}
          aria-label="Details to include"
          className="max-h-48 overflow-auto rounded-lg bg-surface p-2 font-code text-small whitespace-pre-wrap"
        >
          {detailsText(facts)}
        </pre>
      )}
      {notice && <p role="status">{notice}</p>}
    </Dialog>
  );
}

export function HelpDialogs() {
  const shown = useHelpDialog();
  return shown === "shortcuts" ? (
    <ShortcutsSheet />
  ) : shown === "notes" ? (
    <WhatsNew />
  ) : shown === "report" ? (
    <ReportProblem />
  ) : null;
}
