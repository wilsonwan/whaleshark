import { missionsFeature, missionThreadsFeature } from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { vi } from "vite-plus/test";
import type { ConnectionStatus, Session } from "../sessions";
import { currentView, getHistory, renderApp, showView } from "./app";
import { busyFriends, missionId } from "./missions";
import { createMockSource } from "./sessions";

type Sample = ReturnType<typeof busyFriends>;
type Source = ReturnType<typeof createMockSource>;

/** The id of the part whose thread has a session with this name. */
export const idOf = (name: string) => name.padEnd(22, "_");
export const nameOf = (id: string) => id.replace(/_+$/, "");
export const listPlace = { kind: "mission", machine: "local", id: missionId } as const;
export const threadPlace = (name: string) => ({ ...listPlace, thread: idOf(name) });
export const view = () => currentView(getHistory());
export const focused = () => document.activeElement;
export const button = (name: string | RegExp) => screen.getByRole("button", { name });

export const pane = () => within(screen.getByRole("complementary", { name: "Project pane" }));
export const row = (name: string) =>
  document.querySelector<HTMLElement>(`[data-thread="${idOf(name)}"]`)!;
const control = (name: string, kind: string) =>
  document.querySelector<HTMLElement>(
    `[data-thread-row="${idOf(name)}"] [data-control="${kind}"]`,
  )!;
export const tickOf = (name: string) => control(name, "tick");
export const dotsOf = (name: string) => control(name, "menu");
export const tickedOnes = () =>
  [...document.querySelectorAll('[data-control="tick"][aria-checked="true"]')].map((box) =>
    nameOf(box.closest<HTMLElement>("[data-thread-row]")!.dataset.threadRow!),
  );
/** The threads of a group on the screen, by the names of their sessions, or null without it. */
export const group = (name: string) => {
  const section = screen.queryByRole("region", { name });
  return section && [...section.querySelectorAll<HTMLElement>("[data-thread]")].map(threadName);
};
const threadName = (element: HTMLElement) => nameOf(element.dataset.thread!);
export const everyRow = () =>
  [...document.querySelectorAll<HTMLElement>("[data-thread]")].map(threadName);

export const thread = () => within(screen.getByRole("region", { name: /^Thread/ }));
export const reply = () =>
  screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Reply in the thread" });
export const chatBox = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });

export function sourceOf(change: (sample: Sample) => void = () => {}) {
  const all = busyFriends();
  change(all);
  return createMockSource(all.sample, { missions: [all.mission] });
}

/** The project with the threads in every state, at its list or at one of its threads. */
export async function openProject({
  source = sourceOf(),
  at = listPlace,
  ...options
}: {
  source?: Source;
  at?: typeof listPlace | ReturnType<typeof threadPlace>;
  width?: number;
} = {}) {
  const app = renderApp({ source, ...options });
  act(() => showView(at));
  await screen.findByText(/^Joining works now/);
  if (at === listPlace && (options.width ?? 1440) > 1000)
    await waitFor(() => row("laptop").getBoundingClientRect());
  else await reply();
  const { user } = app;
  return {
    ...app,
    source,
    /** Opens the menu of a row with its dots. */
    openMenu: async (name: string) => {
      await user.hover(row(name));
      await user.click(dotsOf(name));
      return menu();
    },
    put: (id: string, fields: Partial<Session>) => {
      const session = source.getState()!.sessions.find((one) => one.id === id)!;
      act(() => source.put({ sessions: [{ ...session, ...fields } as Session] }));
    },
  };
}

export const menu = () => within(screen.getByRole("menu"));
export const entry = (name: string | RegExp) => menu().getByRole("menuitem", { name });
export const entries = () =>
  menu()
    .getAllByRole("menuitem")
    .map((item) => item.querySelector(".truncate")?.textContent ?? item.textContent);
export const isOff = (item: HTMLElement) => item.getAttribute("aria-disabled") === "true";

/** The connection to an older server with these features for threads, or to one that is away. */
export const featuresOf = (features: readonly string[] | null) =>
  ({
    source: "server",
    state: features
      ? {
          state: "connected",
          machine: "local",
          socket: "demo",
          connection: 0,
          features: [missionsFeature, missionThreadsFeature, ...features],
        }
      : { state: "connecting", machine: "local", socket: "demo" },
    machine: null,
    live: features !== null,
    tooOld: false,
  }) as unknown as ConnectionStatus;

type Call = NonNullable<Source["missions"]>["call"];

/** Puts something in place of the answers to `missions.changeThread`, for as long as it gives any. */
export function interceptThreads(
  source: Source,
  answer: (params: { thread: string; resolved?: boolean }, go: () => Promise<unknown>) => unknown,
) {
  const missions = source.missions!;
  const { call } = missions;
  return vi.spyOn(missions, "call").mockImplementation(((method: never, params: never) => {
    const go = () => call.call(missions, method, params) as Promise<unknown>;
    return method === "missions.changeThread" ? answer(params, go) : go();
  }) as Call);
}

/** A promise that the test settles. */
export function held() {
  let release = () => {};
  const wait = new Promise<void>((resolve) => (release = resolve));
  return { wait, release };
}
