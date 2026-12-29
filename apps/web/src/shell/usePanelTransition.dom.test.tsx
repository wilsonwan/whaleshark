import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { writeSavedSetting } from "../saved-settings";
import { useFastClock } from "../test/fast-clock";
import { usePanelTransition } from "./usePanelTransition";

beforeEach(useFastClock);

interface Panel {
  shown: boolean;
  place?: string;
}

function startPanel(duration?: number) {
  if (duration !== undefined) writeSavedSetting("panels.duration", duration);
  const seen: boolean[] = [];
  const { result, rerender } = renderHook(
    ({ shown, place }: Panel) => {
      const moves = usePanelTransition(shown, place);
      seen.push(moves);
      return moves;
    },
    { initialProps: { shown: false } as Panel },
  );
  const pass = (ms: number) => act(() => void vi.advanceTimersByTime(ms));
  return { moves: () => result.current, show: rerender, pass, seen };
}

test.each([
  [undefined, 190],
  [400, 400],
])("with the choice %s the movement stays on for %i ms and is over soon after", (choice, ms) => {
  const { moves, show, pass } = startPanel(choice);
  expect(moves()).toBe(false);
  show({ shown: true });
  expect(moves()).toBe(true);
  pass(ms);
  expect(moves()).toBe(true);
  pass(100);
  expect(moves()).toBe(false);
});

test("at 400 it is still on after 300 ms, and turning back begins the time again", () => {
  const { moves, show, pass } = startPanel(400);
  show({ shown: true });
  pass(300);
  expect(moves()).toBe(true);
  show({ shown: false });
  pass(400);
  expect(moves()).toBe(true);
  pass(100);
  expect(moves()).toBe(false);
});

test("at 0 it is never on", () => {
  const { show, pass, seen } = startPanel(0);
  show({ shown: true });
  pass(10);
  show({ shown: false });
  expect(new Set(seen)).toEqual(new Set([false]));
});

test("a change of the time counts from the next movement", () => {
  const { moves, show, pass } = startPanel(400);
  show({ shown: true });
  act(() => writeSavedSetting("panels.duration", 0));
  pass(400);
  expect(moves()).toBe(true);
  pass(100);
  show({ shown: false });
  expect(moves()).toBe(false);
});

test("going to another place moves nothing, whatever the time", () => {
  const { moves, show } = startPanel(400);
  show({ shown: true, place: "another" });
  expect(moves()).toBe(false);
  show({ shown: false, place: "another" });
  expect(moves()).toBe(true);
  show({ shown: false, place: "" });
  expect(moves()).toBe(false);
});
