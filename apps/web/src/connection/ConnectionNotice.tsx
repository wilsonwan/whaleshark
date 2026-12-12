import type { ReactNode } from "react";
import { localMachine, type ServerState } from "../desktop/server";
import { useMachinesStore, useNoticeMachine } from "../machines/context";
import { useConnection, useSource } from "../sessions/data";
import { Button } from "../ui/Button";
import { ServerSetup, SetupMessage, useSetupResult } from "./ServerSetup";
import { noticeText, sideToUpdate, type NoticeText } from "./status";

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

export function ConnectionNotice({ hasData }: { hasData: boolean }) {
  const status = useConnection();
  const machine = useNoticeMachine(status.source === "server" ? status.state : undefined);
  const result = useSetupResult();
  const store = useMachinesStore();
  const source = useSource();
  if (status.source !== "server") return null;
  const { state } = status;
  const text = hasData ? undefined : noticeText(state, machine, status.tooOld);
  if (!text && !result) return null;
  const localRetry = text && machine.local && state.state !== "connected";
  return (
    <Notice title={text?.title ?? "Server setup on this computer"}>
      {text ? <ConnectionDetails state={state} text={text} /> : null}
      {text && !machine.local && result ? <p>Server setup on this computer</p> : null}
      <SetupMessage>
        {result && !result.ok && !localRetry ? (
          <Button
            onClick={() => (store ? store.desktop.retry(localMachine) : source.retryConnection())}
          >
            {machine.local ? "Try again" : "Try again on this computer"}
          </Button>
        ) : null}
      </SetupMessage>
    </Notice>
  );
}

function ConnectionDetails({ state, text }: { state: ServerState; text: NoticeText }) {
  switch (state.state) {
    case "connecting":
      return null;
    case "connected":
      return (
        <>
          <p className="text-muted">Server version {state.server.version}</p>
          <ServerSetup state={state} />
        </>
      );
    case "not-running":
      return (
        <>
          <p className="text-muted">
            The app connects when the server starts. A server that is updating its database also
            refuses connections until it finishes.
          </p>
          <ServerSetup state={state}>
            <TryAgain />
          </ServerSetup>
        </>
      );
    case "unavailable":
      return (
        <>
          <p className="text-muted [overflow-wrap:anywhere] whitespace-pre-line">{state.message}</p>
          <TryAgain />
        </>
      );
    case "incompatible":
      return (
        <>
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
        </>
      );
    case "needs-person":
      return (
        <>
          <p className="text-muted [overflow-wrap:anywhere] whitespace-pre-line">{state.message}</p>
          <p className="text-muted">{text.advice}</p>
          <TryAgain />
        </>
      );
    case "not-installed":
      return (
        <>
          <p className="text-muted">{text.advice}</p>
          <TryAgain />
        </>
      );
  }
}
