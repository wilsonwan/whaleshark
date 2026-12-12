import type { ReactNode } from "react";
import { useMachines, useMachinesStore, useNoticeMachine } from "../machines/context";
import { useConnection, useSource } from "../sessions/data";
import { Button } from "../ui/Button";
import { noticeText, sideToUpdate } from "./status";

function Retry({ id, needsPerson = false }: { id: string; needsPerson?: boolean }) {
  const source = useSource();
  const store = useMachinesStore();
  const { machines } = useMachines();
  const inactive = machines.find((machine) => machine.id === id)?.active === false;
  const connect = needsPerson || inactive;
  const retry = () => {
    if (!store) return source.retryConnection();
    if (inactive) store.desktop.connect(id);
    else store.desktop.retry(id);
  };
  return (
    <div>
      <Button variant={connect ? "primary" : "default"} onClick={retry}>
        {connect ? "Connect" : "Try again"}
      </Button>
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
        </Notice>
      );
    case "not-running":
      return (
        <Notice title={title}>
          <p className="text-muted">
            The app connects when the server starts. A server that is updating its database also
            refuses connections until it finishes.
          </p>
          <Retry id={state.machine} />
        </Notice>
      );
    case "unavailable":
      return (
        <Notice title={title}>
          <p className="text-muted [overflow-wrap:anywhere] whitespace-pre-line">{state.message}</p>
          <Retry id={state.machine} />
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
          <Retry id={state.machine} />
        </Notice>
      );
    case "needs-person":
      return (
        <Notice title={title}>
          <p className="text-muted [overflow-wrap:anywhere] whitespace-pre-line">{state.message}</p>
          {text.advice ? <p className="text-muted">{text.advice}</p> : null}
          <Retry id={state.machine} needsPerson />
        </Notice>
      );
    case "not-installed":
      return (
        <Notice title={title}>
          <p className="text-muted">{text.advice}</p>
          <Retry id={state.machine} />
        </Notice>
      );
  }
}
