import { useContext, useLayoutEffect, useState, useSyncExternalStore } from "react";
import { useDesktop } from "../connection";
import { useMachines, useMachinesStore } from "../machines";
import { ConversationSession, showSessionPage, splitId, useSource } from "../sessions";
import { showToolsTab, useToolsPaneBeside } from "../shell";
import { Button } from "../ui/Button";
import type { View } from "./desktop";
import { dropBrowserMark } from "./marks";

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
    if (!id || !pane || !route || !machine || !session) return;
    return pane.watch(
      { machine, route, session },
      undefined,
      (view) => {
        if (view.shortcut !== undefined || (only && view.agentPage !== only)) return;
        if (view.state === "empty") dropBrowserMark(id, view.agentPage);
        if (view.state === "empty" || (!only && view.sharing !== "shared"))
          setPage((old) => (old?.agentPage === view.agentPage ? undefined : old));
        else setPage(view);
      },
      true,
    );
  }, [id, pane, machine, route, session, only]);
  return page;
}

export function ShowAgentPage({ page }: { page: string }) {
  const id = useContext(ConversationSession);
  const source = useSource();
  const beside = useToolsPaneBeside();
  const view = useAgentPage(id, page);
  if (!id || view?.agentPage !== page) return null;
  function show() {
    selectPage(page);
    showToolsTab("browser");
  }
  return (
    <Button
      size="small"
      className="mt-1"
      onClick={() => (beside ? show() : showSessionPage(source, id, show))}
    >
      Show in Browser
    </Button>
  );
}
