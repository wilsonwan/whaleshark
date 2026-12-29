import { act, fireEvent, screen, within } from "@testing-library/react";
import { Profiler } from "react";
import { expect, test, vi } from "vite-plus/test";
import type { Session } from "../sessions";
import { renderApp, showView } from "../test/app";
import { ProjectWithSecond, showBeside } from "../test/beside-chat";
import { friendsSource, missionId } from "../test/missions";
import { useFakeClock } from "../test/sessions";

vi.hoisted(() => vi.resetModules());
vi.mock(import("../missions/MissionView"), async (original) => {
  const all = await original();
  return {
    ...all,
    MissionView: (props) => <ProjectWithSecond Project={all.MissionView} {...props} />,
  };
});

/** Called with the session of a conversation each time that something in it is drawn again. */
const redrawn = vi.fn<(session: string) => void>();
vi.mock(import("../sessions/QuickReply"), async (original) => {
  const all = await original();
  return {
    ...all,
    QuickReplies: ({ session, children }) => (
      <all.QuickReplies session={session}>
        <Profiler id={session} onRender={redrawn}>
          {children}
        </Profiler>
      </all.QuickReplies>
    ),
  };
});

test("each conversation draws again for itself alone", async () => {
  useFakeClock();
  const source = friendsSource();
  const { user } = renderApp({ source });
  showBeside({ session: "invite" });
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  await screen.findByText(/^Joining works now/);
  const inside = (id: string) =>
    within(document.querySelector<HTMLElement>(`[data-conversation="${id}"]`)!);
  const box = await inside("invite").findByRole("textbox", { name: "Message" });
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
  expect(await drawn(() => put("invite", { state: "working" }))).toEqual(["invite"]);
  expect(await drawn(() => put("chat", { state: "working" }))).toEqual(["chat"]);
  expect(await drawn(() => user.type(box, "a"))).toEqual(["invite"]);
  expect(
    await drawn(() => fireEvent.pointerDown(inside("chat").getByText(/^Joining works now/))),
  ).toEqual([]);
});
