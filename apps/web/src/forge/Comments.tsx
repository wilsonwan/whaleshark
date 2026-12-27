import {
  useEffectEvent,
  createContext,
  Fragment,
  useContext,
  useLayoutEffect,
  useState,
  type ReactNode,
} from "react";
import type { ForgeComment, ForgeIssue } from "@whaleshark/protocol";
import { Markdown } from "../markdown";
import { Button } from "../ui/Button";
import { Revealed } from "../ui/Revealed";
import { Ago } from "./Rows";
import { cx, disabledLook, fieldLook } from "../ui/classes";
import { Avatar } from "./Avatar";
import { useWho } from "./ItemDetails";
import { ItemEdits, ItemSlots } from "./ItemFrame";
import { useRead } from "./reads";

type Kind = "issue" | "pullRequest";

function useExpansion(revision: number, kind: Kind) {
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
  return { kind, whole, setWhole, selected, setSelected, expand };
}
const Expansion = createContext<ReturnType<typeof useExpansion> | null>(null);
export function Conversation({
  children,
  revision,
  kind,
}: {
  children: ReactNode;
  revision: number;
  kind: Kind;
}) {
  return <Expansion.Provider value={useExpansion(revision, kind)}>{children}</Expansion.Provider>;
}
/** One comment, drawn as a message. `bare` leaves out the bubble, inside a review thread's card. */
export function Comment({ item, bare = false }: { item: ForgeComment; bare?: boolean }) {
  const { kind, whole, setWhole, selected, setSelected, expand } = useContext(Expansion)!;
  const { login: me } = useContext(ItemEdits);
  const who = useWho();
  const comment = whole?.id === item.id ? whole : item;
  const login = comment.author?.login ?? "ghost";
  const yours = !bare && login === me;
  return (
    <article className={cx("flex min-w-0 gap-2.5", bare && "px-3 py-2.5", yours && "justify-end")}>
      {!yours && <Avatar login={login} />}
      <div
        className={cx(
          "flex min-w-0 flex-col gap-1.5",
          !bare && "max-w-[90%] rounded-card px-3.5 py-2.5",
          !bare && (yours ? "rounded-br-mark bg-user-msg" : "rounded-tl-mark bg-fill"),
          bare && "flex-1",
        )}
      >
        <p className="text-small text-muted">
          <span className="font-medium text-primary">
            <Revealed controls text={who(login)} />
          </span>{" "}
          <Ago time={comment.createdAt} />
          {comment.fromApp === true && " · Sent from Whaleshark"}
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
                  (forge) => forge.comment({ id: item.id, kind }),
                  (r) => setWhole(r.comment),
                );
              }}
            >
              Show the whole comment
            </Button>
          ))}
        {selected === item.id && expand.status}
      </div>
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
export interface ActivityEvent {
  key: string;
  /** When it happened, in milliseconds. Events at the same time keep their order. */
  at: number;
  content: ReactNode;
}

/** What happened, oldest first: comments as messages, and the events between them. */
export function Activity({
  issue,
  events,
  restart,
}: {
  issue: Pick<ForgeIssue, "number" | "commentPage">;
  events: ActivityEvent[];
  restart: () => void;
}) {
  const [page, setPage] = useState(() => appendComments([], issue.commentPage));
  const load = useRead();
  const { kind } = useContext(Expansion)!;
  const { comment, commentWaits, disabled } = useContext(ItemEdits);
  const slots = useContext(ItemSlots);
  function more() {
    load.read(
      (forge) => forge.comments({ kind, number: issue.number, cursor: page.next! }),
      (next) => setPage(appendComments(page.items, next)),
      (failure) => {
        if (failure.code !== "invalid_params") return false;
        restart();
        return true;
      },
    );
  }
  const comments = page.items.map((item) => ({
    key: "comment:" + item.id,
    at: item.createdAt,
    content: <Comment item={item} />,
  }));
  const loadedTo = page.more ? (comments.at(-1)?.at ?? 0) : Number.POSITIVE_INFINITY;
  const all = [...comments, ...events].toSorted((a, b) => a.at - b.at);
  const drawn = (part: ActivityEvent[]) =>
    part.map(({ key, content }) => <Fragment key={key}>{content}</Fragment>);
  return (
    <div className="flex max-w-215 flex-col gap-3">
      {drawn(all.filter(({ at }) => at <= loadedTo))}
      {page.items.length === 500
        ? page.more && <p>Showing the first 500 comments.</p>
        : page.next && (
            <Button size="small" className="self-center" disabled={load.busy} onClick={more}>
              Load more comments
            </Button>
          )}
      {load.status}
      {drawn(all.filter(({ at }) => at > loadedTo))}
      <div ref={slots?.setComment} className="peer empty:hidden" />
      {comment && (
        <button
          type="button"
          disabled={disabled}
          onClick={comment}
          className={cx(
            "min-h-11 px-3.5 text-left text-ui text-subtle peer-[:not(:empty)]:hidden",
            fieldLook,
            disabledLook,
          )}
        >
          {commentWaits ? "Continue your comment" : "Write a comment"}
        </button>
      )}
    </div>
  );
}
