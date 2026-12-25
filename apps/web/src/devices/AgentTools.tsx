import { deviceToolsFeature } from "@whaleshark/protocol";
import { useDevicePort, useDevices } from "./port";
import { ReadTerms, ToolsProgress, useInstallation } from "./ToolsSetup";
import type { DevicePort } from "./source";

function Terms({ port, ...accepting }: TermsProps & { port: DevicePort }) {
  const { offer, hasFailed } = useInstallation(port);
  if (hasFailed) return <p className="wrap-anywhere text-muted">{accepting.where}</p>;
  return (
    <div className="-ml-2.5 min-h-8">
      {offer && <ReadTerms terms={offer.terms} {...accepting} />}
    </div>
  );
}

interface TermsProps {
  /** Says where the terms are, for when the server cannot give them. */
  where: string | undefined;
  canAccept: boolean;
  accept: () => void;
}

/** Google's terms for the tools that an agent asks for, to read and to accept. */
export function AgentToolsTerms(props: TermsProps) {
  const port = useDevicePort(deviceToolsFeature);
  return port ? (
    <Terms port={port} {...props} />
  ) : (
    <p className="wrap-anywhere text-muted">{props.where}</p>
  );
}

/** How far the installation is that an agent waits for. */
export function AgentToolsProgress() {
  const port = useDevicePort(deviceToolsFeature);
  const setup = useDevices(port)?.setup;
  if (!port || !setup?.progress || setup.version) return null;
  return (
    <div className="-mx-2.5 max-w-125">
      <ToolsProgress port={port} version={undefined} progress={setup.progress} />
    </div>
  );
}
