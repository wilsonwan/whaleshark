import { useState } from "react";
import { useDesktop } from "../connection/ServerSetup";
import { useFacts } from "../help/facts";
import { openLogs, useLogsFailure } from "../help/logs";
import { detailsText } from "../help/report";
import { closeSettings, showSettingsPage } from "../shell/overlays";
import { openGettingStarted } from "../start/progress";
import { Button } from "../ui/Button";
import { UpdateSettings } from "../update/Updates";
import { appVersionLabel } from "./app-version";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

export function AboutPage() {
  const { app, sandboxOff } = useDesktop();
  return (
    <SettingsPageBody>
      {app && (
        <SettingsGroup title="Whaleshark">
          <SettingsRow
            name="App version"
            control={() => <span>{appVersionLabel(app.version)}</span>}
          />
          {sandboxOff && (
            <p className="px-3.5 py-1.5 text-small text-muted">
              Chromium’s sandbox is off because this system blocks user namespaces.
            </p>
          )}
        </SettingsGroup>
      )}
      <UpdateSettings />
      <HelpGroup />
      <SettingsGroup title="Legal">
        <SettingsRow
          name="Open source licences"
          description="The software and other work in Whaleshark, with the licence of each."
          control={() => <Button onClick={() => showSettingsPage("licences")}>Open</Button>}
        />
      </SettingsGroup>
    </SettingsPageBody>
  );
}

function HelpGroup() {
  const { logs } = useDesktop();
  const [facts, listers] = useFacts();
  const logsFailure = useLogsFailure();
  const [copied, setCopied] = useState<"copied" | "failed" | null>(null);
  async function copy() {
    try {
      await navigator.clipboard.writeText(detailsText(facts));
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
  }
  return (
    <SettingsGroup title="Help">
      {listers}
      <SettingsRow
        name="Getting started"
        description="The first steps: a connection, its agents and a first project."
        control={() => (
          <Button
            onClick={() => {
              closeSettings();
              openGettingStarted();
            }}
          >
            Open
          </Button>
        )}
      />
      {logs && (
        <SettingsRow
          name="Open logs folder"
          description="The logs of the server on this computer."
          failure={logsFailure}
          control={() => <Button onClick={() => void openLogs(logs)}>Open</Button>}
        />
      )}
      <SettingsRow
        name="Copy details for a bug report"
        description="The app's version, the system, and each connection's server and agent versions. Connections are named by number."
        failure={copied === "failed" ? "The details could not be copied." : null}
        control={() => (
          <span className="flex items-center gap-2">
            {copied === "copied" && (
              <span role="status" className="text-small text-muted">
                Copied
              </span>
            )}
            <Button onClick={() => void copy()}>Copy</Button>
          </span>
        )}
      />
    </SettingsGroup>
  );
}
