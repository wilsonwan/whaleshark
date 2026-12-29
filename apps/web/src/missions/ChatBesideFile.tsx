import { Check, ChevronDown, Ellipsis } from "lucide-react";
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode, type RefObject } from "react";
import { composerOf, focusComposer } from "../composer";
import { plainText } from "../git";
import { conversationOf, type Session, useTakenConversation } from "../sessions";
import { useHeaderPlaces } from "../shell";
import { cx } from "../ui/classes";
import { focusOnceShown } from "../ui/focus-once-shown";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { Revealed } from "../ui/Revealed";

/** A conversation that can stand beside a file. */
export interface Choice {
  /** The thread that has it. Null for the chat of the project. */
  thread: { id: string; title: string } | null;
  isShown: boolean;
  choose: () => void;
}

const nameOf = ({ thread }: Choice) => (thread ? plainText(thread.title) : "Chat");

const menuOf = (label: string) =>
  function ConversationMenu({ children }: { children?: ReactNode }) {
    return (
      <Menu
        align="end"
        trigger={<IconButton label={label} icon={<Ellipsis />} className="order-3" />}
      >
        {children}
      </Menu>
    );
  };
const ChatMenu = menuOf("Chat menu");
const ThreadMenu = menuOf("Thread menu");

function NameOrMenu({
  choices,
  shown,
  onChange,
}: {
  choices: readonly Choice[];
  shown: Choice;
  onChange: () => void;
}) {
  const button = useRef<HTMLButtonElement>(null);
  const isChosen = useRef(false);
  const name = nameOf(shown);
  const words = (
    <bdi className="min-w-0 truncate">
      <Revealed text={name} />
    </bdi>
  );
  return (
    <h2 title={name} className="flex min-w-0 flex-1 text-ui font-semibold">
      {choices.length > 1 ? (
        <Menu
          onOpenChange={(open) => {
            if (open) isChosen.current = false;
          }}
          finalFocus={() => (isChosen.current ? false : (button.current ?? true))}
          trigger={
            <button
              ref={button}
              type="button"
              className="flex min-w-0 items-center gap-1 rounded-mark px-1 text-left hover:bg-hover data-popup-open:bg-hover"
            >
              {words}
              <ChevronDown aria-hidden className="size-4 shrink-0 text-muted" />
            </button>
          }
        >
          {choices.map((choice) => (
            <MenuItem
              key={choice.thread?.id ?? "chat"}
              role="menuitemradio"
              aria-checked={choice.isShown}
              icon={choice.isShown && <Check className="text-accent" />}
              onClick={() => {
                if (choice.isShown) return;
                isChosen.current = true;
                onChange();
                choice.choose();
              }}
            >
              <Revealed text={nameOf(choice)} />
            </MenuItem>
          ))}
        </Menu>
      ) : (
        <span className="flex min-w-0 px-1">{words}</span>
      )}
    </h2>
  );
}

function OnceFree({ session, children }: { session: string; children: ReactNode }) {
  return useTakenConversation(session) ? children : <div className="min-h-0 flex-1" />;
}

/** One conversation of a project beside a file, under a bar with its name and its own buttons. */
export function ChatBesideFile({
  ref,
  choices,
  session,
  words,
  hasBox,
  tint,
  notice,
  buttons,
  className,
  onFocus,
  children,
}: {
  ref: RefObject<HTMLElement | null>;
  choices: readonly Choice[];
  session: Session | undefined;
  /** What stands here while there is no session. */
  words: string;
  hasBox: boolean;
  tint: string | undefined;
  notice: ReactNode;
  /** The last buttons of the bar. */
  buttons: ReactNode;
  className: string;
  onFocus: () => void;
  children: (session: Session) => ReactNode;
}) {
  const shown = choices.find(({ isShown }) => isShown)!;
  const { thread } = shown;
  const header = useHeaderPlaces(thread ? ThreadMenu : ChatMenu);
  const id = session?.id;
  const wantsFocus = useRef(false);
  useLayoutEffect(() => {
    if (!wantsFocus.current || id === undefined) return;
    return focusOnceShown(
      () => {
        const target = hasBox ? composerOf(id) : conversationOf(id);
        return target && ref.current?.contains(target) ? target : undefined;
      },
      () => wantsFocus.current,
      (target) => {
        wantsFocus.current = false;
        if (target && hasBox) focusComposer(id, "end");
      },
    );
  }, [ref, id, hasBox]);
  return (
    <section
      ref={ref}
      aria-label={thread ? `Thread: ${nameOf(shown)}` : "Chat"}
      style={tint && !thread ? ({ "--user-msg-bg": tint } as CSSProperties) : undefined}
      className={cx("flex min-h-0 flex-col", className)}
      onFocusCapture={onFocus}
    >
      <div className="flex min-w-0 items-center gap-1 py-2 pr-2 pl-3">
        <NameOrMenu choices={choices} shown={shown} onChange={() => (wantsFocus.current = true)} />
        <div ref={header.setButtons} className="flex shrink-0 items-center gap-1 empty:hidden" />
        {buttons}
      </div>
      {notice}
      <header.Provider value={header.places}>
        {session ? (
          <OnceFree key={session.id} session={session.id}>
            {children(session)}
          </OnceFree>
        ) : (
          <p className="min-h-0 flex-1 px-4 py-2 text-small text-muted">{words}</p>
        )}
      </header.Provider>
    </section>
  );
}
