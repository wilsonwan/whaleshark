import { currentView, useHistory } from "../history";
import { useSource, useSourceState } from "../sessions";
import { canEdit, threadShownBy, type ThreadDesk, useThreadOf } from "./thread-desk";
import { ResolveItem, TakeOutItem } from "./ThreadItems";

const menuButton = () => document.querySelector("[data-session-menu]");

/** What can be done with the thread whose own page is open. Nothing on every other page. */
export function ThreadPageItem() {
  const source = useSource();
  const view = currentView(useHistory());
  const rows = useSourceState()?.sessions;
  const session = view.kind === "session" ? rows?.find(({ id }) => id === view.id) : undefined;
  const shown = session && threadShownBy(source, session);
  return shown ? <Item {...shown} /> : null;
}

function Item({ desk, id }: { desk: ThreadDesk; id: string }) {
  const { thread } = useThreadOf(desk, id);
  const place = { desk, id, at: "page", from: menuButton } as const;
  return (
    <>
      <TakeOutItem {...place} />
      {canEdit(desk, thread) && <ResolveItem {...place} thread={thread} />}
    </>
  );
}
