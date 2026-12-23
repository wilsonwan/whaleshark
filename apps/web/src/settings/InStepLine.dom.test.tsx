import { act, render, screen } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { followSettings, writeSavedSetting } from "../saved-settings";
import { connectedState, fakeServer, flush, result } from "../test/server";
import { InStepLine } from "./InStepLine";

async function show(features: string[]) {
  const fake = fakeServer(connectedState(1, "0.0.0", features));
  followSettings("kiln", fake.server);
  render(<InStepLine computer="kiln" />);
  await act(flush);
  return fake;
}

test("says that the settings are the same, when they last were, and that they are not shared", async () => {
  const fake = await show(["saved-settings"]);
  expect(screen.getByText("Settings are being compared…")).toBeTruthy();
  fake.replyTo("savedSettings.subscribe", result({ settings: [] }));
  await act(flush);
  expect(screen.getByText("Settings are the same here and there")).toBeTruthy();
  act(() => fake.setState({ state: "connecting", socket: "kiln", machine: "kiln" }));
  expect(screen.getByText(/^Settings were last the same /)).toBeTruthy();
  act(() => writeSavedSetting("sameEverywhere", false));
  expect(screen.getByText("Settings are not shared, as chosen in General")).toBeTruthy();
});

test("says that the server is too old", async () => {
  const fake = await show([]);
  expect(screen.getByText(/because the server there is too old/)).toBeTruthy();
  expect(fake.requests).toEqual([]);
});

test("says that the clocks are apart", async () => {
  const fake = await show(["saved-settings"]);
  const at = Date.now() + 10 * 24 * 60 * 60 * 1000;
  const stamp = { at, count: 0, by: "aaaaaaaaaaaa-bbbbbbbb" };
  fake.replyTo(
    "savedSettings.subscribe",
    result({ settings: [{ name: "theme", value: "dark", stamp }] }),
  );
  await act(flush);
  expect(screen.getByText(/the clocks here and there are more than a day apart/)).toBeTruthy();
});
