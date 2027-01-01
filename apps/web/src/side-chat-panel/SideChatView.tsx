import { maxMessageLength } from "@whaleshark/protocol";
import { Archive, Ellipsis, Plus, Trash2 } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  useRef,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  activeRecording,
  DictatedField,
  EndButton,
  ExcerptChips,
  finishBeforeSend,
  quoteLinks,
  sendHints,
  sendWaits,
  sideChatDraft,
  withExcerpts,
  type Ask,
  putInBox,
  useBoxSend,
  useSendKey,
} from "../composer";
import { Button as RowButton } from "@base-ui/react/button";
import { Dialog } from "../ui/Dialog";
import { displayTitle, newKey, useSource, type Session } from "../sessions";
import { SideConversation } from "../timeline";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import {
  boundChat,
  chatState,
  listTab,
  newChatTab,
  rememberChat,
  showChatTab,
  tabForChat,
  takeFocusWanted,
  useChatList,
  type ChatTab,
} from "../side-chat";
import { useSideChat } from "./use-side-chat";

const purpose = "Ask about this session while the agent goes on. It never sees what you ask here.";

const Quiet = ({ children }: { children: ReactNode }) => (
  <div className="m-auto flex max-w-80 flex-col items-center gap-3 p-4 text-center text-muted">
    {children}
  </div>
);

export function SideChatList({ session }: { session: Session }) {
  const source = useSource();
  const [archived, setArchived] = useState(false);
  const [error, setError] = useState<string>();
  const { chats, failure } = useChatList(session.id, archived);
  async function choose(id: string) {
    if (archived) {
      const result = await source.restoreSideChat(id);
      if (!result.ok) return setError(result.failure.message);
    }
    showChatTab(tabForChat(session, id));
  }
  return (
    <section aria-label="Side chats" className="flex min-h-0 flex-col gap-2 overflow-y-auto p-3">
      <h2 className="font-semibold">{archived ? "Archived side chats" : "Side chats"}</h2>
      <div className="flex flex-wrap gap-1">
        <Button size="small" onClick={() => showChatTab(newChatTab())}>
          New side chat
        </Button>
        <Button
          size="small"
          onClick={() => {
            setError(undefined);
            setArchived(!archived);
          }}
        >
          {archived ? "Side chats" : "Archived"}
        </Button>
      </div>
      {(error || failure) && <p role="alert">{error || failure}</p>}
      {chats?.length === 0 && (
        <p className="text-muted">{archived ? "No archived side chats" : "No side chats yet"}</p>
      )}
      {chats?.map((row) => (
        <RowButton
          key={row.id}
          className="flex w-full shrink-0 items-center gap-2 rounded-row px-2 py-2 text-ui hover:bg-hover"
          onClick={() => void choose(row.id)}
        >
          <span className="min-w-0 flex-1 truncate text-left" title={row.title}>
            {row.title}
          </span>
          <span className="text-small text-muted">{chatState[row.state]}</span>
          {archived && <span>Restore</span>}
        </RowButton>
      ))}
    </section>
  );
}

export function SideChatView({
  session,
  tab,
  title,
  newest,
}: {
  session: Session;
  tab?: ChatTab;
  title?: string;
  newest?: string;
}) {
  const source = useSource();
  const sendKey = useSendKey();
  const { id, project } = session;
  const draft = useMemo(
    () => sideChatDraft(source, { id, project }, tab),
    [source, id, project, tab],
  );
  const [target] = useState(() => {
    if (!tab) return;
    const chat = boundChat(session, tab);
    if (chat || tab !== "side-chat") return { chat };
    return draft.hasUnsent ? { legacy: true } : { chat: newest };
  });
  const [confirm, setConfirm] = useState(false);
  const side = useSideChat(session.id, draft, target);
  const { chat, failure, replaced, online } = side;
  useEffect(() => {
    if (tab && chat && !chat.deleted) rememberChat(session, tab, chat.id, chat.empty);
  }, [session, tab, chat]);
  const { text, excerpts, question } = useSyncExternalStore(draft.subscribe, draft.read);
  const root = useRef<HTMLElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      if (takeFocusWanted()) root.current?.querySelector("textarea")?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const addExcerpt = useCallback<Ask>(
    (excerpt, comment) => {
      const asked = putInBox(draft, id, excerpt);
      document.getSelection()?.removeAllRanges();
      if (comment) comment(asked);
      else root.current?.querySelector("textarea")?.focus();
    },
    [draft, id],
  );
  const recording = activeRecording(draft);
  const written = text.trim() !== "" || excerpts.length > 0;
  const open = chat && !chat.deleted ? chat : undefined;

  const canSend =
    !question && open && !side.stale && !open.working && online && (written || recording);

  async function deliver() {
    const { text, excerpts } = draft.read();
    const message = withExcerpts(excerpts, text.trim());
    if (!message) return;
    if (Array.from(message).length > maxMessageLength)
      return side.refuse("This is too long for one message. Make it shorter.");
    if (draft.read().question) return;
    const key = side.keyed ? newKey() : undefined;
    const pending = { text, excerpts, key };
    draft.update({ text: "", excerpts: [], question: pending });
    if (draft.savingFailed) {
      side.refuse("Could not save the question on this device.");
      draft.finishQuestion(false);
      return;
    }
    const accepted = await side.ask(message, quoteLinks(excerpts), key);
    const current = draft.read().question;
    if (accepted !== undefined && (key ? current?.key === key : current === pending))
      draft.finishQuestion(accepted);
  }
  const send = () => {
    if (!canSend) return;
    finishBeforeSend(
      draft,
      session.agent,
      side.whileCurrent(() => void deliver()),
    );
  };
  useBoxSend(draft, send);

  return (
    <section
      ref={root}
      data-side-chat
      aria-label="Side chat"
      className="flex min-h-0 flex-1 flex-col"
      onFocus={(event) => {
        if (event.target instanceof HTMLTextAreaElement) side.freshen();
      }}
    >
      {tab && (
        <div className="flex shrink-0 items-center gap-2 px-3 pb-2">
          <div className="min-w-0 flex-1">
            <h2 className="truncate font-semibold" title={title}>
              {title}
            </h2>
            <p className="truncate text-small text-muted" title={displayTitle(session.title)}>
              Read-only · {displayTitle(session.title)}
            </p>
          </div>
          <Button size="small" variant="quiet" onClick={() => showChatTab(listTab)}>
            Side chats
          </Button>
          <Menu trigger={<IconButton label="Side chat menu" icon={<Ellipsis />} />}>
            <MenuItem icon={<Plus />} onClick={() => showChatTab(newChatTab())}>
              New side chat
            </MenuItem>
            {open && !open.empty && (
              <MenuItem icon={<Archive />} disabled={!online} onClick={() => setConfirm(true)}>
                Archive side chat
              </MenuItem>
            )}
          </Menu>
          <Dialog
            open={confirm}
            onOpenChange={setConfirm}
            title="Archive side chat?"
            description={`Archive “${title}”? You can restore it from Archived.`}
            footer={
              <>
                <Button onClick={() => setConfirm(false)}>Cancel</Button>
                <Button
                  onClick={() => {
                    setConfirm(false);
                    void side.remove();
                  }}
                >
                  Archive side chat
                </Button>
              </>
            }
          />
        </div>
      )}
      {!tab && open && !open.empty && (
        <div className="flex shrink-0 justify-end px-3">
          <Menu trigger={<IconButton label="Side chat menu" icon={<Ellipsis />} />}>
            <MenuItem icon={<Plus />} disabled={!online} onClick={() => void side.renew()}>
              New side chat
            </MenuItem>
            <MenuItem icon={<Trash2 />} disabled={!online} onClick={() => void side.remove()}>
              Delete side chat
            </MenuItem>
          </Menu>
        </div>
      )}
      {chat ? (
        <SideConversation
          key={chat.id}
          chat={chat.id}
          empty={chat.empty}
          working={chat.working}
          session={session}
          ask={addExcerpt}
        >
          {chat.deleted ? (
            <Quiet>
              <p role="status">{tab ? "Side chat archived" : "Side chat deleted"}</p>
              <div className="flex gap-1.5">
                <Button disabled={!online} onClick={() => void side.restore(chat.id)}>
                  Undo
                </Button>
                <Button
                  disabled={!online}
                  onClick={() => (tab ? showChatTab(newChatTab()) : void side.open())}
                >
                  New side chat
                </Button>
              </div>
            </Quiet>
          ) : (
            chat.empty && (
              <Quiet>
                <p>{purpose}</p>
                {chat.costsMore && !chat.working && (
                  <p className="text-small">
                    The first answer reads this long conversation again, so it costs more.
                  </p>
                )}
              </Quiet>
            )
          )}
        </SideConversation>
      ) : (
        <Quiet>
          <p>{purpose}</p>
        </Quiet>
      )}
      <div className="flex shrink-0 flex-col gap-1.5 px-3 pt-1 pb-3">
        {open && !open.empty && open.costsMore && !open.working && (
          <p className="text-small text-muted">
            The next answer reads this long conversation again, so it costs more.
          </p>
        )}
        {replaced && (
          <p role="status" className="flex items-center gap-1 text-small text-muted">
            Earlier side chat deleted
            <Button size="small" variant="quiet" onClick={() => void side.restore(replaced)}>
              Undo
            </Button>
          </p>
        )}
        {failure && (
          <p role="alert" className="text-small text-error wrap-anywhere">
            {failure}
          </p>
        )}
        {!chat?.deleted && (
          <>
            <ExcerptChips
              box={draft}
              session={id}
              conversation={chat?.id}
              excerpts={excerpts}
              remove={(excerpt) =>
                draft.update({ excerpts: excerpts.filter((other) => other !== excerpt) })
              }
            />
            <div className="flex items-end gap-1.5">
              <div className="min-w-0 flex-1">
                <DictatedField
                  draft={draft}
                  session={session.id}
                  label="Ask a quick question"
                  placeholder="Ask a quick question"
                  disabled={false}
                  onEnter={send}
                  onOpen={() => showChatTab(tab ?? "side-chat")}
                />
              </div>
              <EndButton
                sendKey={sendKey}
                action={
                  open?.working
                    ? { kind: "stop", label: "Stop" }
                    : {
                        kind: "send",
                        disabled: !canSend,
                        ...(recording && { hint: sendHints.words }),
                        ...(recording?.send && { working: sendWaits.words }),
                      }
                }
                onPress={(kind) => {
                  if (kind === "stop") void side.stop();
                  else send();
                }}
              />
            </div>
          </>
        )}
      </div>
    </section>
  );
}
