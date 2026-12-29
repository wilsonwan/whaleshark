import { currentView, useHistory } from "../history";
import { useSource, useSourceState } from "../sessions";
import { canEdit, threadShownBy, type ThreadDesk, useThreadOf } from "./thread-desk";
import { ResolveItem } from "./ThreadItems";

const menuButton = () => document.querySelector("[data-session-menu]");

/** Resolves the thread whose own page is open, or opens it again. Nothing on every other page. */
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
  if (!canEdit(desk, thread)) return null;
  return <ResolveItem desk={desk} id={id} at="page" from={menuButton} thread={thread} />;
}
