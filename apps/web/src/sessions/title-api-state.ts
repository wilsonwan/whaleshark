import { useEffect, useState } from "react";
import type { SessionSource, MachineSettings, ConnectionStatus } from "./data";

export type ApiStatus = Awaited<ReturnType<SessionSource["titleApiState"]>> | undefined;

export function useTitleApiState(target?: {
  source: SessionSource;
  settings: MachineSettings | null;
  connection: ConnectionStatus;
}) {
  const source = target?.source;
  const api = target?.settings?.titleApi;
  const [revision, setRevision] = useState(0);
  const [status, setStatus] = useState<ApiStatus>();
  useEffect(() => {
    let current = true;
    setStatus(undefined);
    if (source)
      void source.titleApiState().then((reply) => {
        if (current) setStatus(reply);
      });
    return () => {
      current = false;
    };
  }, [
    source,
    target?.connection,
    api?.kind,
    api?.address,
    target?.settings?.titleKeySet,
    revision,
  ]);
  return { status, refresh: () => setRevision((n) => n + 1) };
}
