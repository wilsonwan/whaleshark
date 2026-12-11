import { protocolMajor } from "@whaleshark/protocol";
import type { ReactNode } from "react";
import { connectionSummary, toneDot } from "../connection/status";
import { useConnection, useSource } from "../sessions/data";
import { Button } from "../ui/Button";
import { cx } from "../ui/classes";
import { SettingsGroup, SettingsPageBody } from "./SettingsGroup";

function Detail({ term, children }: { term: string; children: ReactNode }) {
  return (
    <div className="flex gap-3">
      <dt className="w-36 shrink-0 text-muted">{term}</dt>
      <dd className="min-w-0 [overflow-wrap:anywhere]">{children}</dd>
    </div>
  );
}

/**
  The connections: in the desktop app, one row for the server on this computer, with its state
  and what is known about it. In a plain browser, a note that the window shows sample data.
*/
export function ConnectionsPage() {
  const source = useSource();
  const status = useConnection();
  if (status.source === "sample") {
    return (
      <p className="text-muted">This window shows sample data. It is not connected to a server.</p>
    );
  }
  const { state } = status;
  const { text, tone } = connectionSummary(status);
  const server =
    state.state === "connected"
      ? { version: state.server.version, protocol: state.protocol }
      : state.state === "incompatible"
        ? { version: state.server.version, protocol: state.serverProtocol }
        : null;
  return (
    <SettingsPageBody>
      <SettingsGroup title="Machines">
        <div aria-label="This computer" role="group" className="flex flex-col gap-3 px-3.5 py-3">
          <div className="flex items-center gap-3">
            <span className="min-w-0 flex-1 text-ui font-medium">This computer</span>
            {state.state === "connected" ? null : (
              <Button onClick={() => source.retryConnection()}>Try again</Button>
            )}
          </div>
          <dl className="flex flex-col gap-1.5 text-small">
            <Detail term="State">
              <span className="flex items-center gap-2">
                <span aria-hidden className={cx("size-2 shrink-0 rounded-full", toneDot[tone])} />
                {text}
              </span>
            </Detail>
            {status.machine ? <Detail term="Machine name">{status.machine}</Detail> : null}
            {state.socket ? (
              <Detail term="Socket">
                <span className="font-code text-code">{state.socket}</span>
              </Detail>
            ) : null}
            {server ? (
              <>
                <Detail term="Server version">{server.version}</Detail>
                <Detail term="Server protocol">{server.protocol}</Detail>
              </>
            ) : null}
            <Detail term="App protocol">{protocolMajor}</Detail>
            {state.state === "unavailable" ? <Detail term="Message">{state.message}</Detail> : null}
          </dl>
        </div>
      </SettingsGroup>
    </SettingsPageBody>
  );
}
