import { act, render, screen } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { followSettings, writeSavedSetting } from "../saved-settings";
import { connectedState, fakeServer, flush, result } from "../test/server";
import { InStepProblem, InStepText } from "./InStepLine";

async function show(features: string[]) {
  const fake = fakeServer(connectedState(1, "0.0.0", features));
  followSettings("kiln", fake.server);
  render(
    <>
      <section aria-label="Row">
        <InStepProblem computer="kiln" />
      </section>
      <section aria-label="Details">
        <InStepText computer="kiln" />
      </section>
    </>,
  );
  await act(flush);
  return fake;
}

const row = () => screen.getByRole("region", { name: "Row" }).textContent;
const details = () => screen.getByRole("region", { name: "Details" }).textContent;

test("says in the details alone that all is well, or that nothing is shared", async () => {
  const fake = await show(["saved-settings"]);
  expect(details()).toBe("Settings are being compared…");
  fake.replyTo("savedSettings.subscribe", result({ settings: [] }));
  await act(flush);
  expect(details()).toBe("Settings are the same here and there");
  expect(row()).toBe("");
  act(() => fake.setState({ state: "connecting", socket: "kiln", machine: "kiln" }));
  expect(details()).toMatch(/^Settings were last the same /);
  expect(row()).toBe("");
  act(() => writeSavedSetting("sameEverywhere", false));
  expect(details()).toBe("Settings are not shared, as chosen in General");
  expect(row()).toBe("");
});

test("says that the server is too old", async () => {
  const fake = await show([]);
  expect(details()).toMatch(/because the server there is too old/);
  expect(row()).toBe(details());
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
  expect(details()).toMatch(/the clocks here and there are more than a day apart/);
  expect(row()).toBe(details());
});
