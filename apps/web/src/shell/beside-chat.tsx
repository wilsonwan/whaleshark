import { act } from "@testing-library/react";
import {
  useSyncExternalStore,
  type ComponentProps,
  type ComponentType,
  type ReactNode,
} from "react";
import type { MissionView } from "../missions";
import { useSourceState } from "../sessions";
import { IconButton } from "../ui/IconButton";
import { Menu } from "../ui/Menu";
import { useHeaderPlaces } from "./PageHeader";
import { SessionView } from "./SessionView";

interface Beside {
  /** The session whose conversation stands beside the chat of a project. */
  session: string | null;
  visible: boolean;
  /** Whether the chat with the coordinator is drawn. */
  chat: boolean;
}

const alone: Beside = { session: null, visible: true, chat: true };
let beside = alone;
const listeners = new Set<() => void>();

export function showBeside(next: Partial<Beside>) {
  act(() => {
    beside = { ...beside, ...next };
    for (const listener of listeners) listener();
  });
}

export function resetBeside() {
  beside = alone;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function SecondMenu({ children }: { children?: ReactNode }) {
  return (
    <Menu
      finalFocus={() => !document.activeElement?.hasAttribute("data-conversation-find")}
      trigger={<IconButton label="Second menu" icon={null} />}
    >
      {children}
    </Menu>
  );
}

function Second({ id, visible }: { id: string; visible: boolean }) {
  const session = useSourceState()?.sessions.find((row) => row.id === id);
  const header = useHeaderPlaces(SecondMenu);
  if (!session) return null;
  return (
    <section aria-label="Second">
      <header>
        <div ref={header.setBelongsTo} />
        <div ref={header.setButtons} />
      </header>
      <header.Provider value={header.places}>
        <SessionView key={id} session={session} visible={visible} />
      </header.Provider>
    </section>
  );
}

type Props = ComponentProps<typeof MissionView>;

/** Draws a project with a second conversation beside its chat, as `showBeside` asks for. */
export function ProjectWithSecond({
  Project,
  view,
  chat,
}: Props & { Project: ComponentType<Props> }) {
  const { session, visible, chat: hasChat } = useSyncExternalStore(subscribe, () => beside);
  return (
    <Project
      view={view}
      chat={(coordinator, inPlaceOfComposer) => (
        <>
          {hasChat && chat(coordinator, inPlaceOfComposer)}
          {session !== null && <Second id={session} visible={visible} />}
        </>
      )}
    />
  );
}
