import { useSavedSetting } from "../saved-settings";
import {
  BookOpen,
  CircleHelp,
  Compass,
  Download,
  FolderOpen,
  Keyboard,
  MessageSquareWarning,
  RotateCw,
  Sparkles,
} from "lucide-react";
import { useId, useState } from "react";
import { commands, holdsWords } from "../commands/registry";
import { shortcutGroups } from "../commands/groups";
import { useDesktop } from "../connection";
import { openSettings, useOverlays } from "../shell/overlays";
import { openGettingStarted } from "../start";
import { Badge } from "../ui/Badge";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { IconButton } from "../ui/IconButton";
import { KeyCaps } from "../ui/KeyHint";
import { Menu, MenuItem, MenuSeparator } from "../ui/Menu";
import { Switch } from "../ui/Switch";
import { canCheck, check, useUpdate } from "../update/current";
import { closeHelp, focusAfterHelp, openHelp, useHelpDialog } from "./dialogs";
import { useNotesUnread } from "./notes";
import { guideLink } from "./guide";
import { openPage, releases } from "./links";
import { detailsText, issueLink, reportText } from "./report";
import { forgetUnfinishedReport, keepUnfinishedReport, unfinishedReport } from "./unfinished";
import { useFacts, versionLine, versionText } from "./facts";
import { WhatsNew } from "./WhatsNew";
import { openLogs } from "./logs";
import { cx, fieldLook } from "../ui/classes";

export function HelpMenu() {
  useSavedSetting("keyboard.shortcuts");
  const desktop = useDesktop();
  const { logs } = desktop;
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
            {unread && <Badge variant="working">New</Badge>}
          </span>
        </MenuItem>
        <MenuItem icon={<BookOpen />} onClick={() => openPage(guideLink("docs/README.md"))}>
          Documentation
        </MenuItem>
        <MenuSeparator />
        <MenuItem icon={<MessageSquareWarning />} onClick={() => openHelp("report")}>
          Report a problem…
        </MenuItem>
        {logs && (
          <MenuItem
            icon={<FolderOpen />}
            onClick={() =>
              void openLogs(logs).then((failed) => {
                if (failed) openSettings("about", "Open logs folder");
              })
            }
          >
            Open logs folder
          </MenuItem>
        )}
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
            void navigator.clipboard?.writeText(versionText(desktop)).then(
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
          className="pointer-events-none absolute top-1 right-1 size-1.5 rounded-full bg-working"
        />
      )}
    </span>
  );
}

/** Keys that always do the same in one place, so they are not among the shortcuts in Settings. */
const fixedKeys = {
  name: "In an open file",
  shortcuts: [
    { name: "Last line", command: { id: "file.last-line", shortcuts: ["Ctrl+End"] } },
    { name: "First line", command: { id: "file.first-line", shortcuts: ["Ctrl+Home"] } },
  ],
};

function fixedKeysFor(query: string) {
  const shortcuts = fixedKeys.shortcuts.filter(({ name, command }) =>
    holdsWords([name, ...command.shortcuts, fixedKeys.name].join(" "), query),
  );
  return shortcuts.length ? [{ name: fixedKeys.name, shortcuts }] : [];
}

function ShortcutsSheet() {
  useSavedSetting("keyboard.shortcuts");
  const [query, setQuery] = useState("");
  const groups = [...shortcutGroups(commands, query), ...fixedKeysFor(query)];
  return (
    <Dialog
      open
      size="sheet"
      title="Keyboard shortcuts"
      finalFocus={focusAfterHelp}
      onOpenChange={(open) => !open && closeHelp()}
    >
      <input
        type="search"
        aria-label="Search shortcuts"
        placeholder="Search shortcuts"
        className={cx(fieldLook, "h-8.5 px-3")}
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="grid gap-x-8 gap-y-4 min-[700px]:grid-cols-2">
        {groups.map((group) => (
          <section key={group.name} aria-label={group.name} className="flex flex-col gap-1">
            <h3 className="text-small text-muted">{group.name}</h3>
            {group.shortcuts.map(({ name, command }) => (
              <p key={command.id} className="flex items-center justify-between gap-3 py-0.5">
                <span>{name}</span>
                <span className="flex flex-wrap justify-end gap-x-3 gap-y-1">
                  {command.shortcuts.map((keys) => (
                    <KeyCaps key={keys} keys={keys} />
                  ))}
                </span>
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

function ReportProblem() {
  const [typed, setTyped] = useState(unfinishedReport);
  const [include, setInclude] = useState(true);
  const [showing, show] = useState(false);
  const [notice, setNotice] = useState("");
  const [missing, setMissing] = useState(false);
  const [facts, listers] = useFacts();
  const preview = useId();
  const { happened, expected } = typed;
  const report = { happened, expected, facts: include ? facts : null };
  function type(next: typeof typed) {
    setTyped(next);
    keepUnfinishedReport(next);
  }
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
    const copied = await copy(reportText(report));
    if (copied) forgetUnfinishedReport();
    setNotice(copied ? "The report is on the clipboard." : "Could not copy the report.");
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
    forgetUnfinishedReport();
    openPage(url);
  }
  return (
    <Dialog
      open
      size="large"
      title="Report a problem"
      finalFocus={focusAfterHelp}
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
          className={cx(fieldLook, "px-3 py-2 font-normal")}
          value={happened}
          onChange={(event) => type({ happened: event.target.value, expected })}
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
          className={cx(fieldLook, "px-3 py-2 font-normal")}
          value={expected}
          onChange={(event) => type({ happened, expected: event.target.value })}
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
          className="max-h-48 overflow-auto rounded-card bg-fill p-2 font-code text-small whitespace-pre-wrap"
        >
          {detailsText(facts)}
        </pre>
      )}
      {notice && <p role="status">{notice}</p>}
    </Dialog>
  );
}

/** Rendered in the shell and in the settings window; the one the person is in shows the dialog. */
export function HelpDialogs({ inSettings = false }: { inSettings?: boolean }) {
  const shown = useHelpDialog();
  const { settings } = useOverlays();
  if ((settings !== null) !== inSettings) return null;
  return shown === "shortcuts" ? (
    <ShortcutsSheet />
  ) : shown === "notes" ? (
    <WhatsNew />
  ) : shown === "report" ? (
    <ReportProblem />
  ) : null;
}
