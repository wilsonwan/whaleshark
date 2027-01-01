import { useEffect, useState } from "react";
import { useDesktop } from "../connection";
import {
  backgroundOf,
  type WindowsServer,
  type WindowsServerMode,
  useBackground,
  usePhonesDoor,
  useSetBackground,
  type DesktopPhones,
  type OpenNetwork,
} from "../desktop";
import { GuideLink } from "../help";
import { Button } from "../ui/Button";
import { SegmentedControl } from "../ui/SegmentedControl";
import { Switch } from "../ui/Switch";
import { ForwardSetting } from "./ForwardSetting";
import { LeftOut, MachineScope } from "./MachineCaption";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const notAtSignIn =
  "Windows does not start Whaleshark when you sign in, because that is turned off in the settings of Windows, under Apps, then Startup.";

const modes = [
  { value: "windows", label: "Windows" },
  { value: "wsl", label: "Linux in WSL" },
] as const;

function ServerSetting({ server }: { server: WindowsServer }) {
  const { window } = useDesktop();
  const [selected, setSelected] = useState<WindowsServerMode>();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  useEffect(() => {
    let current = true;
    void server.selected().then(
      (mode) => {
        if (current) setSelected(mode);
      },
      () => {
        if (current) setFailure("Could not read the saved choice. Reopen Settings to try again.");
      },
    );
    return () => {
      current = false;
    };
  }, [server]);
  async function choose(mode: WindowsServerMode) {
    setBusy(true);
    setFailure(undefined);
    const result = await server.choose(mode);
    if (result.ok) setSelected(mode);
    else setFailure(result.message);
    setBusy(false);
  }
  const changed = selected !== undefined && selected !== server.active;
  const active = server.active === "windows" ? "Windows" : "Linux in WSL";
  return (
    <SettingsRow
      name="Run the server in"
      description="Windows and Linux in WSL each have their own projects, sessions, agents and settings. Switch back to see yours again."
      lines={[`This computer currently uses ${active}.`]}
      failure={failure}
      control={(id) => (
        <SegmentedControl
          aria-labelledby={id}
          options={modes}
          value={selected ?? server.active}
          disabled={busy || !selected}
          onValueChange={(mode) => void choose(mode)}
        />
      )}
      below={
        changed
          ? () => (
              <div className="flex flex-wrap items-center gap-2">
                <p role="status" className="text-small text-muted">
                  Your choice takes effect when you restart Whaleshark. Closing to the tray keeps
                  the current server.
                </p>
                {window?.restart && (
                  <Button size="small" disabled={busy} onClick={() => window.restart?.()}>
                    Restart Whaleshark
                  </Button>
                )}
              </div>
            )
          : undefined
      }
    />
  );
}

function KeepRunningSetting() {
  const desktop = useDesktop();
  const background = backgroundOf(desktop);
  const state = useBackground(background);
  const { busy, failure, set } = useSetBackground(background);
  if (!background) return null;
  return (
    <SettingsRow
      name="Keep running in the background"
      description={
        desktop.windowsServer?.active === "windows"
          ? "When you close the window, Whaleshark and the server keep running. Whaleshark also starts when you sign in. To stop it, right-click its icon next to the clock and choose Quit."
          : "When you close the window, Whaleshark stays next to the clock of Windows, so phones can connect and automations run. It also starts when you sign in. To stop it, right-click its icon there and choose Quit."
      }
      lines={state.notAtSignIn ? [notAtSignIn] : undefined}
      failure={failure}
      control={(id) => (
        <Switch
          aria-labelledby={id}
          checked={state.on}
          disabled={busy}
          onCheckedChange={(on) => void set(on)}
        />
      )}
    />
  );
}

const names = {
  public: "Phones may connect on public networks",
  organisation: "Phones may connect on networks of organisations",
};

function Agreed({ phones, network }: { phones: DesktopPhones; network: OpenNetwork }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const stop = async () => {
    setBusy(true);
    setFailure(undefined);
    const reply = await phones.stopAllowing(network);
    setBusy(false);
    if (!reply.ok) setFailure(reply.message);
  };
  return (
    <SettingsRow
      name={names[network]}
      description="You allowed this when you added a phone. On private networks and over Tailscale phones can always connect."
      failure={failure}
      control={() => (
        <div className="flex items-center gap-2">
          {busy ? (
            <span role="status" className="text-small text-muted">
              Press Yes when Windows asks…
            </span>
          ) : null}
          <Button size="small" disabled={busy} onClick={() => void stop()}>
            Stop allowing
          </Button>
        </div>
      )}
    />
  );
}

/** What the person agreed to besides private networks, while Windows has the rule for it. */
function AgreedNetworks() {
  const phones = useDesktop().linux?.phones;
  const { agreed } = usePhonesDoor(phones);
  return phones
    ? agreed?.map((network) => <Agreed key={network} phones={phones} network={network} />)
    : null;
}

const whatStays = [
  "Linux stays, with your folders, sessions and agents, and so do the rules in the firewall of Windows. Nothing of them is deleted without you.",
];

function Removing() {
  const native = useDesktop().windowsServer?.active === "windows";
  return (
    <SettingsRow
      name="Uninstall Whaleshark"
      description="In the settings of Windows, under Apps, then Installed apps."
      lines={native ? ["Your server data stays in your Windows user folder."] : whatStays}
      note={
        !native && <GuideLink page="docs/remove-from-windows.md">How to delete that too</GuideLink>
      }
      control={() => null}
    />
  );
}

export function WindowsPage() {
  const { windowsServer } = useDesktop();
  return (
    <SettingsPageBody>
      <SettingsGroup title="This computer">
        {windowsServer && <ServerSetting server={windowsServer} />}
        <KeepRunningSetting />
        <AgreedNetworks />
      </SettingsGroup>
      <SettingsGroup
        title="Port forwarding"
        note={<LeftOut />}
        actions={<MachineScope own={false} />}
      >
        <ForwardSetting />
      </SettingsGroup>
      <SettingsGroup title="Removing Whaleshark">
        <Removing />
      </SettingsGroup>
    </SettingsPageBody>
  );
}
