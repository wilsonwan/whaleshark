import { useContext, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { useDesktop } from "../connection";
import { useMachines, useMachinesStore } from "../machines";
import { ConversationSession, splitId } from "../sessions";
import { showToolsTab, useToolsPaneBeside } from "../shell";
import { Button } from "../ui/Button";
import type { View } from "./desktop";

let selected: string | undefined;
const listeners = new Set<() => void>();

export function selectPage(page?: string) {
  if (selected === page) return;
  selected = page;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useSelectedPage() {
  return useSyncExternalStore(subscribe, () => selected);
}

export function useAgentPage(id?: string | null, only?: string) {
  const pane = useDesktop().browser?.pane;
  const parsed = id ? splitId(id) : undefined;
  const machine = parsed?.machine;
  const session = parsed?.id;
  const owner = useMachines().machines.find((item) => item.id === machine);
  const sample = useMachinesStore()?.sampleBrowser;
  const route = owner?.active ? (owner.route ?? (sample ? 1 : undefined)) : undefined;
  const [page, setPage] = useState<View>();
  useLayoutEffect(() => {
    setPage(undefined);
    if (!pane || !route || !machine || !session) return;
    return pane.watch(
      { machine, route, session },
      undefined,
      (view) => {
        if (view.shortcut !== undefined) return;
        setPage(view.state === "empty" || (only && view.agentPage !== only) ? undefined : view);
      },
      true,
    );
  }, [pane, machine, route, session, only]);
  return page;
}

export function ShowAgentPage({ page }: { page: string }) {
  const id = useContext(ConversationSession);
  const beside = useToolsPaneBeside();
  const view = useAgentPage(beside ? id : null, page);
  if (view?.agentPage !== page) return null;
  return (
    <Button
      size="small"
      className="mt-1"
      onClick={() => {
        selectPage(page);
        showToolsTab("browser");
      }}
    >
      Show in Browser
    </Button>
  );
}
