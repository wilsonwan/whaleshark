import {
  missionsFeature,
  missionThreadsFeature,
  type Params,
  type Result,
} from "@whaleshark/protocol";
import { act, screen, waitFor, within } from "@testing-library/react";
import { expect, vi } from "vite-plus/test";
import { showSession, type ConnectionStatus, type Session } from "../sessions";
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
export const showMore = (user: ReturnType<typeof renderApp>["user"], name: string) =>
  user.click(
    within(screen.getByRole("region", { name })).getByRole("button", { name: /^Show more · / }),
  );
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

/**
 * Presses a control of a row that comes with the pointer. The pointer of the test leaves the row for
 * a moment on its way to the control, so the focus has to keep that there.
 */
export async function pressControl(
  user: ReturnType<typeof renderApp>["user"],
  name: string,
  find: (name: string) => HTMLElement,
) {
  await user.hover(row(name));
  act(() => find(name).focus());
  await user.click(find(name));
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
  act(() => showView(listPlace));
  await screen.findByText(/^Joining works now/);
  if ("thread" in at) {
    act(() => showSession(source, nameOf(at.thread)));
    await reply();
  } else await screen.findByRole("searchbox", { name: "Search threads" });
  const { user } = app;
  return {
    ...app,
    source,
    /** Opens the menu of a row with its dots. */
    openMenu: async (name: string) => {
      await pressControl(user, name, dotsOf);
      await menuOpened();
    },
    put: (id: string, fields: Partial<Session>) => {
      const session = source.getState()!.sessions.find((one) => one.id === id)!;
      act(() => source.put({ sessions: [{ ...session, ...fields } as Session] }));
    },
  };
}

/** Waits for a menu that takes letters. */
export async function menuOpened() {
  const open = await screen.findByRole("menu");
  await waitFor(() => expect(open.contains(document.activeElement)).toBe(true));
}

/** What the app says failed. A message box has an alert of its own, which is empty. */
export const failures = () =>
  screen.queryAllByRole("alert").filter(({ textContent }) => textContent !== "");
export async function failure() {
  await waitFor(() => expect(failures()).toHaveLength(1));
  return failures()[0]!;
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

export function interceptHistory(
  source: Source,
  page: (params: Params<"missions.threads">) => Promise<Result<"missions.threads">>,
) {
  const store = source.missions!;
  const { call } = store;
  return vi
    .spyOn(store, "call")
    .mockImplementation(((method: never, params: never) =>
      method === "missions.threads" ? page(params) : call.call(store, method, params)) as Call);
}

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
