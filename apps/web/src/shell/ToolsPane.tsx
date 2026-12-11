import { useEffect, useLayoutEffect, type ReactNode } from "react";
import { GitView } from "../git/GitView";
import { retireGitStore, setGitCommandSource } from "../git/holder";
import { useOptionalGitSource } from "../git/source";
import type { Session } from "../sessions/model";
import { Tabs, type TabItem } from "../ui/Tabs";
import { showToolsTab, useToolsTab, type ToolsTab } from "./tools-tab";

interface ToolsTabEntry {
  value: ToolsTab;
  label: string;
  panel: (session: Session | null) => ReactNode;
}

/** The tabs of the tools pane, in order. A later tool is one more entry. */
const toolsTabs: readonly ToolsTabEntry[] = [
  {
    value: "git",
    label: "Git",
    panel: (session) =>
      session ? (
        <GitView key={session.id} session={session} />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-center text-muted">
          Open a session to see its Git status
        </div>
      ),
  },
];

/**
  The content of the tools pane: a tab list, and the chosen tab's panel for the session open in
  the centre. A panel is drawn only while the pane is shown.
*/
export function ToolsPane({ session, shown }: { session: Session | null; shown: boolean }) {
  const source = useOptionalGitSource();
  const tab = useToolsTab();
  const open = session !== null;
  useLayoutEffect(() => {
    setGitCommandSource(source);
    return () => setGitCommandSource(null);
  }, [source]);
  useEffect(() => {
    if (!open) retireGitStore();
  }, [open]);
  const items: TabItem<ToolsTab>[] = toolsTabs.map((entry) => ({
    value: entry.value,
    label: entry.label,
    panel: shown && source ? entry.panel(session) : null,
  }));
  return (
    <Tabs
      aria-label="Tool tabs"
      tabs={items}
      value={tab}
      onValueChange={showToolsTab}
      className={[
        "min-h-0 flex-1 bg-canvas pt-2",
        "[&>[role=tablist]]:px-3",
        "[&>[role=tabpanel]]:flex [&>[role=tabpanel]]:min-h-0 [&>[role=tabpanel]]:flex-1 [&>[role=tabpanel]]:flex-col",
      ].join(" ")}
    />
  );
}
