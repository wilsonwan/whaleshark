import { ArrowUpRight } from "lucide-react";
import { useDesktop } from "../connection";
import { appVersionLabel } from "../help";
import { useCopy } from "../help/copy";
import { openHelp } from "../help/dialogs";
import { serverVersion, systemName, useFacts, versionText } from "../help/facts";
import { openPage, repository } from "../help/links";
import { openLogs, useLogsFailure } from "../help/logs";
import { detailsText } from "../help/report";
import { useMachineName } from "../machines/name";
import { useConnection, useSourceState } from "../sessions";
import { closeSettings, showSettingsPage } from "../shell";
import { openGettingStarted } from "../start";
import { Button } from "../ui/Button";
import { UpdateSettings } from "../update/Updates";
import { settingNameMark } from "./reveal";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const icon = new URL("../../../desktop/assets/icon.png", import.meta.url).href;

export function AboutPage() {
  return (
    <SettingsPageBody>
      <AppHeader />
      <UpdateSettings />
      <ConnectionsGroup />
      <HelpGroup />
      <ProjectGroup />
    </SettingsPageBody>
  );
}

function Copied({ shown }: { shown: boolean }) {
  return (
    <span role="status" className="text-small text-muted">
      {shown ? "Copied" : ""}
    </span>
  );
}

function AppHeader() {
  const desktop = useDesktop();
  const { app, platform, sandboxOff } = desktop;
  const [copied, copy] = useCopy();
  const facts = [
    app ? "Version " + appVersionLabel(app.version) : "Browser build",
    ...(platform ? [systemName(desktop)] : []),
  ];
  return (
    <section
      aria-label="Whaleshark"
      {...{ [settingNameMark]: "Version" }}
      className="flex flex-col gap-2 rounded-card bg-fill p-3.5 transition-colors duration-500 data-found:bg-accent-soft"
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <img alt="" src={icon} className="size-13 shrink-0" />
        <div className="min-w-52 flex-1">
          <h3 className="text-title font-semibold">Whaleshark</h3>
          <p className="text-small text-muted">Run coding agents on your own computers.</p>
          <p className="text-small text-muted wrap-anywhere">{facts.join(" · ")}</p>
        </div>
        {app && (
          <span className="flex items-center gap-2">
            <Copied shown={copied === "copied"} />
            <Button onClick={() => void copy(versionText(desktop))}>Copy version</Button>
          </span>
        )}
      </div>
      {copied === "failed" && (
        <p role="alert" className="text-small text-error">
          The version could not be copied.
        </p>
      )}
      {sandboxOff && (
        <p className="text-small text-muted">
          One layer of protection, the sandbox of Chromium, is off because this system blocks it.
        </p>
      )}
    </section>
  );
}

function ConnectionsGroup() {
  const machines = useSourceState()?.machines;
  const connection = useConnection();
  const name = useMachineName();
  const listed = machines?.length
    ? machines
    : name === null
      ? []
      : [{ id: "connected", name, connection }];
  const rows = listed.filter((machine) => machine.connection.source === "server");
  if (!rows.length) return null;
  return (
    <div
      {...{ [settingNameMark]: "Connections" }}
      className="rounded-card transition-colors duration-500 data-found:bg-accent-soft"
    >
      <SettingsGroup title="Connections">
        {rows.map((machine) => {
          const version = serverVersion(machine.connection);
          return (
            <div
              key={machine.id}
              className="flex flex-wrap items-center justify-between gap-x-4 px-3.5 py-1.5"
            >
              <span className="min-w-0 text-ui font-medium wrap-anywhere">{machine.name}</span>
              <span className="min-w-0 text-small text-muted wrap-anywhere">
                {version === null ? "Not connected" : "Server " + version}
              </span>
            </div>
          );
        })}
      </SettingsGroup>
    </div>
  );
}

function HelpGroup() {
  const { logs } = useDesktop();
  const [facts, listers] = useFacts();
  const logsFailure = useLogsFailure();
  const [copied, copy] = useCopy();
  return (
    <SettingsGroup title="Help">
      {listers}
      <SettingsRow
        name="Getting started"
        description="The first steps again"
        control={(id) => (
          <Button
            aria-describedby={id}
            onClick={() => {
              closeSettings();
              openGettingStarted();
            }}
          >
            Open
          </Button>
        )}
      />
      <SettingsRow
        name="Diagnostics"
        control={() => (
          <Button onClick={() => showSettingsPage("diagnostics", "about")}>Open diagnostics</Button>
        )}
      />
      <SettingsRow
        name="Report a problem"
        description="Prepares it on GitHub for you to check and send"
        control={() => <Button onClick={() => openHelp("report")}>Report…</Button>}
      />
      <SettingsRow
        name="Copy details for a bug report"
        description="Versions and system, without the names of your computers"
        failure={copied === "failed" ? "The details could not be copied." : null}
        control={(id) => (
          <span className="flex items-center gap-2">
            <Copied shown={copied === "copied"} />
            <Button aria-describedby={id} onClick={() => void copy(detailsText(facts))}>
              Copy
            </Button>
          </span>
        )}
      />
      {logs && (
        <SettingsRow
          name="Open logs folder"
          description="What the server on this computer wrote down"
          failure={logsFailure}
          control={(id) => (
            <Button aria-describedby={id} onClick={() => void openLogs(logs)}>
              Open
            </Button>
          )}
        />
      )}
    </SettingsGroup>
  );
}

function ProjectGroup() {
  return (
    <SettingsGroup title="Project">
      <SettingsRow
        name="Source code"
        description={repository.replace("https://", "")}
        control={(id) => (
          <Button
            aria-describedby={id}
            icon={<ArrowUpRight aria-hidden />}
            onClick={() => openPage(repository)}
          >
            Open
          </Button>
        )}
      />
      <SettingsRow
        name="Licence"
        description="Open source, under the MIT licence"
        control={(id) => (
          <Button aria-describedby={id} onClick={() => showSettingsPage("licence")}>
            View
          </Button>
        )}
      />
      <SettingsRow
        name="Open source licences"
        description="Of the software inside Whaleshark"
        control={(id) => (
          <Button aria-describedby={id} onClick={() => showSettingsPage("licences")}>
            Open
          </Button>
        )}
      />
    </SettingsGroup>
  );
}
