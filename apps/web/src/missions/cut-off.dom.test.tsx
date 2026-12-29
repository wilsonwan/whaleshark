import { act, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, expect, test } from "vite-plus/test";
import { missionsOf } from "../sessions";
import { renderApp, showView } from "../test/app";
import { friends, missionId } from "../test/missions";
import { createMockSource, useFakeClock } from "../test/sessions";
import { restoreRealTimers } from "../test/timers";

beforeEach(() => useFakeClock());
afterEach(restoreRealTimers);

test("the row of a thread that a pause cut off says so until it goes on", async () => {
  const { sample, mission } = friends();
  const source = createMockSource(sample, { missions: [{ ...mission, cutOff: ["laptop"] }] });
  renderApp({ source });
  act(() => showView({ kind: "mission", machine: "local", id: missionId }));
  const pane = await screen.findByRole("complementary", { name: "Project pane" });
  const row = () => within(pane).queryByText("Stopped by the pause");
  expect(await within(pane).findByText("Stopped by the pause")).toBeTruthy();
  await act(() => missionsOf(source, "local")!.call("missions.goOn", { id: missionId }));
  expect(row()).toBeNull();
});
