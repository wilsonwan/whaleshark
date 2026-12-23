import { useState } from "react";
import { useDesktop } from "../connection";
import {
  useBackground,
  usePhonesDoor,
  useSetBackground,
  type DesktopPhones,
  type OpenNetwork,
} from "../desktop";
import { GuideLink } from "../help";
import { Button } from "../ui/Button";
import { Switch } from "../ui/Switch";
import { ForwardSetting } from "./ForwardSetting";
import { LeftOut, MachineScope } from "./MachineCaption";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const notAtSignIn =
  "Windows does not start Whaleshark when you sign in, because that is turned off in the settings of Windows, under Apps, then Startup.";

function KeepRunningSetting() {
  const background = useDesktop().linux?.background;
  const state = useBackground(background);
  const { busy, failure, set } = useSetBackground(background);
  if (!background) return null;
  return (
    <SettingsRow
      name="Keep running in the background"
      description="When you close the window, Whaleshark stays next to the clock of Windows, so phones can connect and automations run. It also starts when you sign in. To stop it, right-click its icon there and choose Quit."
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
  "Linux stays, with your projects, sessions and agents, and so do the rules in the firewall of Windows. Nothing of them is deleted without you.",
];

function Removing() {
  return (
    <SettingsRow
      name="Removing Whaleshark"
      description="Uninstall it in the settings of Windows, under Apps, then Installed apps."
      lines={whatStays}
      note={<GuideLink page="docs/remove-from-windows.md">How to delete that too</GuideLink>}
      control={() => null}
    />
  );
}

export function WindowsPage() {
  return (
    <SettingsPageBody>
      <SettingsGroup title="This computer">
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
      <SettingsGroup label="Removing Whaleshark">
        <Removing />
      </SettingsGroup>
    </SettingsPageBody>
  );
}
