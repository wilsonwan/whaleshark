import {
  useEffectEvent,
  createContext,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import type { ForgeComment, ForgeIssue } from "@whaleshark/protocol";
import { Markdown } from "../markdown/Markdown";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { Ago } from "./Rows";
import { cx } from "../ui/classes";
import { useRead } from "./reads";

function useExpansion(revision: number) {
  const [whole, setWhole] = useState<ForgeComment>();
  const [selected, setSelected] = useState<string>();

  const expand = useRead();
  const cancelExpansion = useEffectEvent(() => {
    expand.cancel();
  });
  useLayoutEffect(() => {
    cancelExpansion();
    setWhole(undefined);
    setSelected(undefined);
  }, [revision]);
  return { whole, setWhole, selected, setSelected, expand };
}
const Expansion = createContext<ReturnType<typeof useExpansion> | null>(null);
export function Conversation({ children, revision }: { children: ReactNode; revision: number }) {
  return <Expansion.Provider value={useExpansion(revision)}>{children}</Expansion.Provider>;
}
export function Avatar({ login }: { login: string }) {
  return (
    <span
      aria-hidden
      className="flex size-6 shrink-0 items-center justify-center rounded-full bg-surface-2 text-meta font-medium text-muted uppercase"
    >
      {Array.from(login)[0]}
    </span>
  );
}
/** One comment. `bare` leaves out the card, for comments inside a review thread's card. */
export function Comment({ item, bare = false }: { item: ForgeComment; bare?: boolean }) {
  const { whole, setWhole, selected, setSelected, expand } = useContext(Expansion)!;
  const comment = whole?.id === item.id ? whole : item;
  const login = comment.author?.login ?? "ghost";
  return (
    <article
      key={item.id}
      className={cx(
        "flex flex-col gap-2 px-3 py-2.5",
        !bare && "rounded-lg border border-line bg-surface",
      )}
    >
      <p className="flex items-center gap-2 text-small">
        <Avatar login={login} />
        <span className="font-medium">
          <Revealed controls text={login} />
        </span>
        <span className="text-muted">
          <Ago time={comment.createdAt} />
          {comment.fromApp === true && " · Sent from Whaleshark"}
        </span>
      </p>
      <Markdown text={comment.body} reveal />
      {comment.cut &&
        (whole === comment ? (
          <p>This comment is still cut short.</p>
        ) : (
          <Button
            disabled={selected === item.id && expand.busy}
            onClick={() => {
              setSelected(item.id);
              expand.read(
                (forge) => forge.comment({ id: item.id }),
                (r) => setWhole(r.comment),
              );
            }}
          >
            Show the whole comment
          </Button>
        ))}
      {selected === item.id && expand.status}
    </article>
  );
}
export function appendComments(before: ForgeComment[], page: ForgeIssue["commentPage"]) {
  const room = 500 - before.length;
  return {
    items: before.concat(page.items.slice(0, room)),
    next: page.next,
    more: page.items.length > room || !!page.next,
  };
}
export function Comments({
  issue,
  restart,
}: {
  issue: Pick<ForgeIssue, "number" | "commentPage">;
  restart: () => void;
}) {
  const [page, setPage] = useState(() => appendComments([], issue.commentPage));
  const load = useRead();
  function more() {
    load.read(
      (forge) => forge.comments({ number: issue.number, cursor: page.next! }),
      (next) => setPage(appendComments(page.items, next)),
      (failure) => {
        if (failure.code !== "invalid_params") return false;
        restart();
        return true;
      },
    );
  }
  return (
    <section aria-label="Comments" className="flex flex-col gap-3">
      {page.items.map((item) => (
        <Comment key={item.id} item={item} />
      ))}
      {page.items.length === 500
        ? page.more && <p>Showing the first 500 comments.</p>
        : page.next && (
            <Button disabled={load.busy} onClick={more}>
              Load more comments
            </Button>
          )}
      {load.status}
    </section>
  );
}
