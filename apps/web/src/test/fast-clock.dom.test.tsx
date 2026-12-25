import { screen, waitFor } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { fakeTurn, timersAreFake } from "./fake-turn";
import { setupUser, useFastClock } from "./fast-clock";

test("waits of the page that are far longer than a test may take pass at once, frames included", async () => {
  useFastClock();
  const started = Date.now();
  for (let wait = 0; wait < 40; wait += 1) {
    let shown = false;
    setTimeout(() => requestAnimationFrame(() => (shown = true)), 900);
    await fakeTurn();
    expect(shown).toBe(false);
    await waitFor(() => expect(shown).toBe(true));
  }
  expect(Date.now() - started).toBeGreaterThan(36_000);
});

test("a wait for what never comes ends", async () => {
  useFastClock();
  await expect(screen.findByText("Never")).rejects.toThrow("Never");
});

test("a user acts on the fast clock and on the real one", async () => {
  const field = document.createElement("input");
  document.body.append(field);
  const user = setupUser();
  await user.type(field, "a");
  useFastClock();
  await user.type(field, "b");
  expect(field.value).toBe("ab");
  field.remove();
});

test("the real clock is back in the next test, and frames run on it", async () => {
  expect(timersAreFake()).toBe(false);
  await new Promise(requestAnimationFrame);
});
