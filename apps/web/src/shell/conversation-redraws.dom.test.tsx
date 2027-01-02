import { act, fireEvent, screen, within } from "@testing-library/react";
import { Profiler } from "react";
import { expect, test, vi } from "vite-plus/test";
import type { Session } from "../sessions";
import { renderApp, showView } from "../test/app";
import { friendsSource, missionId } from "../test/missions";
import { useFakeClock } from "../test/sessions";

vi.hoisted(() => vi.resetModules());
/** Called with the session of a conversation each time that something in it is drawn again. */
const redrawn = vi.fn<(session: string) => void>();
vi.mock(import("../sessions"), async (original) => {
  const all = await original();
  return {
    ...all,
    RunningToolsOf: ({ session, children }) => (
      <all.RunningToolsOf session={session}>
        <Profiler id={session} onRender={redrawn}>
          {children}
        </Profiler>
      </all.RunningToolsOf>
    ),
  };
});

test("each conversation draws again for itself alone", async () => {
  useFakeClock();
  const source = friendsSource();
  const { user } = renderApp({ source });
  const place = { kind: "mission", machine: "local", id: missionId } as const;
  act(() => showView({ ...place, thread: "invite".padEnd(22, "_") }));
  await screen.findByText(/^Joining works now/);
  const inside = (id: string) =>
    within(document.querySelector<HTMLElement>(`[data-conversation="${id}"]`)!);
  const box = await inside("invite").findByRole("textbox", { name: "Reply in the thread" });
  const put = (id: string, fields: Partial<Session>) => {
    const row = source.getState()!.sessions.find((entry) => entry.id === id)!;
    act(() => source.put({ sessions: [{ ...row, ...fields } as Session] }));
  };
  const settled = () => act(() => new Promise<void>((done) => setTimeout(done)));
  const drawn = async (step: () => unknown) => {
    await settled();
    redrawn.mockClear();
    await step();
    await settled();
    return [...new Set(redrawn.mock.calls.map(([id]) => id))];
  };
  const write = async () => {
    act(() => {
      source.write("invite", { id: "x", kind: "user", text: "More", time: Date.now() });
    });
    await inside("invite").findByText("More");
  };
  expect(await drawn(write)).toEqual(["invite"]);
  expect(await drawn(() => put("invite", { state: "working" }))).toEqual(["chat", "invite"]);
  expect(await drawn(() => put("chat", { state: "working" }))).toEqual(["chat"]);
  expect(await drawn(() => user.type(box, "a"))).toEqual(["invite"]);
  const line = { kind: "step", text: "Reading" } as const;
  expect(await drawn(() => put("laptop", { line }))).toEqual(["chat"]);
  expect(await drawn(() => put("pairing", { line }))).toEqual(["chat"]);
  expect(await drawn(() => put("mine", { line }))).toEqual([]);
  expect(
    await drawn(() => fireEvent.pointerDown(inside("chat").getByText(/^Joining works now/))),
  ).toEqual([]);
});
