import { Browser, BrowserLabel } from "../browser/Browser";
import { ChangesView } from "../changes/ChangesView";
import { DetailsView } from "../details/DetailsView";
import { FilesView } from "../files/FilesView";
import { X } from "lucide-react";
import { plainText } from "../git/paths";
import { PagePanel } from "../pages/PagePanel";
import { usePageTabs } from "../pages/PageProvider";
import type { PageTab } from "../pages/tabs";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { useSyncExternalStore, useEffect, useLayoutEffect, type ReactNode } from "react";
import { GitView } from "../git/GitView";
import { PullRequestView } from "../git/PullRequestView";
import { retireGitStore, setGitCommandSource, useGitDirectory } from "../git/holder";
import { useGitSource } from "../git/source";
import { useSourceState } from "../sessions/data";
import { folderOwner, type Session } from "../sessions/model";
import { SubagentsView } from "../subagents/SubagentsView";
import { Tabs, type TabItem } from "../ui/Tabs";
import { goneWorktree, goneWorktreeText, type GoneWorktree } from "../worktrees/gone";
import { showToolsTab, useToolsTab, type ToolsTab } from "./tools-tab";

interface ToolsTabEntry {
  value: ToolsTab;
  label: string;
  panel: (session: Session | null, branch?: string, gone?: GoneWorktree) => ReactNode;
}

function GoneWorktreeNotice({ state }: { state: GoneWorktree }) {
  return <div className="m-auto p-4 text-center text-muted">{goneWorktreeText[state]}</div>;
}

const toolsTabs: readonly ToolsTabEntry[] = [
  {
    value: "git",
    label: "Git",
    panel: (session, branch, gone) =>
      gone ? (
        <GoneWorktreeNotice state={gone} />
      ) : session ? (
        <GitView key={JSON.stringify([session.id, branch])} session={session} branch={branch} />
      ) : (
        <div className="flex min-h-0 flex-1 items-center justify-center p-4 text-center text-muted">
          Open a session to see its Git status
        </div>
      ),
  },
  {
    value: "changes",
    label: "Changes",
    panel: (session, branch) =>
      session ? (
        <ChangesView key={JSON.stringify([session.id, branch])} session={session} branch={branch} />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its changes</div>
      ),
  },
  {
    value: "pull-request",
    label: "Pull request",
    panel: (session, branch, gone) =>
      gone ? (
        <GoneWorktreeNotice state={gone} />
      ) : session ? (
        <PullRequestView
          key={JSON.stringify([session.id, branch])}
          session={session}
          branch={branch}
        />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its pull request</div>
      ),
  },
  {
    value: "details",
    label: "Details",
    panel: (session, branch) =>
      session ? (
        <DetailsView key={JSON.stringify([session.id, branch])} session={session} branch={branch} />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its details</div>
      ),
  },
  {
    value: "files",
    label: "Files",
    panel: (session, branch, gone) =>
      gone ? (
        <GoneWorktreeNotice state={gone} />
      ) : session ? (
        <FilesView key={JSON.stringify([session.id, branch])} session={session} branch={branch} />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its files</div>
      ),
  },
  {
    value: "browser",
    label: "Browser",
    panel: (session) => <Browser key={session?.id} session={session} />,
  },
  {
    value: "subagents",
    label: "Subagents",
    panel: (session) =>
      session ? (
        <SubagentsView key={session.id} session={session} />
      ) : (
        <div className="m-auto p-4 text-muted">Open a session to see its subagents</div>
      ),
  },
];

const none: PageTab[] = [];
const empty = () => none;
const skip = () => () => {};

export function ToolsPane({ session, shown }: { session: Session | null; shown: boolean }) {
  const source = useGitSource();
  const tab = useToolsTab();
  const book = usePageTabs();
  const pages = useSyncExternalStore(book?.subscribe ?? skip, book?.snapshot ?? empty, empty);
  const directory = useSourceState();
  const branch = session ? folderOwner(session, directory?.sessions).worktree?.branch : undefined;
  const gone = session ? goneWorktree(session, directory?.sessions) : undefined;
  useGitDirectory(source, session, branch);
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
    label: entry.value === "browser" ? <BrowserLabel session={session} /> : entry.label,
    panel: shown && tab === entry.value ? entry.panel(session, branch, gone) : null,
  }));
  if (book)
    for (const page of pages) {
      const title = plainText(page.title);
      items.push({
        value: page.value,
        name: "Page: " + title,
        label: (
          <>
            Page: <Revealed text={page.title} />
          </>
        ),
        after: (
          <IconButton label={"Close page " + title} icon={<X />} onClick={() => book.close(page)} />
        ),
        panel:
          shown && tab === page.value ? (
            <PagePanel key={page.value} book={book} tab={page} />
          ) : null,
      });
    }
  return (
    <Tabs
      aria-label="Tool tabs"
      tabs={items}
      value={items.some((t) => t.value === tab) ? tab : "git"}
      onValueChange={showToolsTab}
      className={[
        "min-h-0 flex-1 bg-canvas pt-2",
        "[&>[role=tablist]]:px-3",
        pages.length ? "[&>[role=tablist]]:overflow-x-auto [&_[role=tab]]:shrink-0" : "",
        "[&>[role=tabpanel]]:flex [&>[role=tabpanel]]:min-h-0 [&>[role=tabpanel]]:flex-1 [&>[role=tabpanel]]:flex-col",
      ].join(" ")}
    />
  );
}
