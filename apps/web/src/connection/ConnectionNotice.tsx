import type { ReactNode } from "react";
import { useNoticeMachine } from "../machines/context";
import { useConnection, useSource } from "../sessions/data";
import { Button } from "../ui/Button";
import { ServerSetup } from "./ServerSetup";
import { noticeText, sideToUpdate } from "./status";

function TryAgain() {
  const source = useSource();
  return (
    <div>
      <Button onClick={() => source.retryConnection()}>Try again</Button>
    </div>
  );
}

function Notice({ title, children }: { title: string; children?: ReactNode }) {
  return (
    <section
      aria-label="Connection"
      className="mx-2 flex flex-col gap-2 rounded-lg border border-line bg-surface-2 p-3 text-small"
    >
      <p className="font-medium text-primary">{title}</p>
      {children}
    </section>
  );
}

/**
  What the sidebar's list area shows in place of "No sessions yet" while the source holds no
  data: why there is no data, and a way to try again. Nothing while the first attempt runs, or
  once connected to a server that knows the directory.
*/
export function ConnectionNotice() {
  const status = useConnection();
  const machine = useNoticeMachine(status.source === "server" ? status.state : undefined);
  if (status.source !== "server") return null;
  const { state } = status;
  const text = noticeText(state, machine, status.tooOld);
  if (!text) return null;
  const { title } = text;
  switch (state.state) {
    case "connecting":
      return null;
    case "connected":
      return (
        <Notice title={title}>
          <p className="text-muted">Server version {state.server.version}</p>
          <ServerSetup state={state} />
        </Notice>
      );
    case "not-running":
      return (
        <Notice title={title}>
          <p className="text-muted">
            The app connects when the server starts. A server that is updating its database also
            refuses connections until it finishes.
          </p>
          <ServerSetup state={state}>
            <TryAgain />
          </ServerSetup>
        </Notice>
      );
    case "unavailable":
      return (
        <Notice title={title}>
          <p className="text-muted [overflow-wrap:anywhere] whitespace-pre-line">{state.message}</p>
          <TryAgain />
        </Notice>
      );
    case "incompatible":
      return (
        <Notice title={title}>
          <p className="text-primary">
            {sideToUpdate(state.serverProtocol, state.appProtocol) === "server"
              ? "Update the server"
              : "Update this app"}
          </p>
          <p className="text-muted">
            The server speaks protocol {state.serverProtocol}, and this app speaks protocol{" "}
            {state.appProtocol}. Server version {state.server.version}.
          </p>
          {sideToUpdate(state.serverProtocol, state.appProtocol) === "server" ? (
            <ServerSetup state={state}>
              <TryAgain />
            </ServerSetup>
          ) : (
            <TryAgain />
          )}
        </Notice>
      );
    case "needs-person":
      return (
        <Notice title={title}>
          <p className="text-muted [overflow-wrap:anywhere] whitespace-pre-line">{state.message}</p>
          <p className="text-muted">{text.advice}</p>
          <TryAgain />
        </Notice>
      );
    case "not-installed":
      return (
        <Notice title={title}>
          <p className="text-muted">{text.advice}</p>
          <TryAgain />
        </Notice>
      );
  }
}
