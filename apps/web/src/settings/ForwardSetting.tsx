import { agentBrowserAccessFeature } from "@whaleshark/protocol";
import { hasFeature } from "../sessions";
import {
  agentBrowserAccess,
  allowPortForwardStreams,
  discoverSessionPorts,
} from "./machine-settings";
import { useServerDiscovery, useTargets } from "./scope";
import { SwitchSetting } from "./SettingRows";

export function ForwardSetting({ discoveryOnly = false }: { discoveryOnly?: boolean }) {
  const targets = useTargets(false);
  const { discovery } = useServerDiscovery();
  const where = targets.length === 1 ? targets[0]!.name : "these computers";
  return (
    <>
      {targets.map(
        ({ machine, name, connection, settings }) =>
          settings?.agentBrowserAccess !== undefined &&
          hasFeature(connection, agentBrowserAccessFeature) && (
            <SwitchSetting
              key={machine}
              setting={agentBrowserAccess}
              own={machine ?? true}
              name="Agent browser access"
              description={`Let agents use Browser on ${name} unless a folder chooses otherwise. Changes apply when the agent next starts.`}
            />
          ),
      )}
      {discovery && (
        <SwitchSetting
          setting={discoverSessionPorts}
          name="Find local servers"
          description={`Looks for programs serving pages on ${where}. Turning this off leaves running programs and open pages alone.`}
        />
      )}
      {!discoveryOnly && (
        <SwitchSetting
          setting={allowPortForwardStreams}
          name="Allow port forwarding"
          description={`Lets the browser in Whaleshark open pages that programs on ${where} serve. When you turn this off, pages that are open from there stop working.`}
        />
      )}
    </>
  );
}
