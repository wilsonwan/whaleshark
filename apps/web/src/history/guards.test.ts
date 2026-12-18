import { afterEach, expect, test, vi } from "vite-plus/test";
import {
  blockViewChange,
  currentView,
  getHistory,
  goBack,
  resetHistory,
  showView,
  viewVisit,
} from "./history";
const release: Array<() => void> = [];
afterEach(() => {
  for (const remove of release.splice(0)) remove();
  resetHistory();
});
function guard() {
  const ask = vi.fn<(proceed: () => void) => void>();
  const remove = blockViewChange(ask);
  release.push(remove);
  return { ask, remove, proceed: () => ask.mock.calls[0]![0]() };
}
test("leaving requires every active guard in reverse registration order", () => {
  const first = guard();
  const second = guard();
  showView({ kind: "session", id: "s" });
  expect(first.ask).not.toHaveBeenCalled();
  second.proceed();
  expect(first.ask).toHaveBeenCalledOnce();
  expect(currentView(getHistory())).toEqual({ kind: "new" });
  first.proceed();
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "s" });
});
test("a removed guard or an old visit cannot resume navigation", () => {
  const old = guard();
  showView({ kind: "session", id: "old" });
  old.remove();
  old.proceed();
  expect(currentView(getHistory())).toEqual({ kind: "new" });
  const live = guard();
  const before = viewVisit();
  showView({ kind: "session", id: "first" });
  showView({ kind: "session", id: "second" });
  live.ask.mock.calls[1]![0]();
  expect(viewVisit()).toBe(before + 1);
  goBack();
  expect(live.ask).toHaveBeenCalledTimes(3);
  live.ask.mock.calls[2]![0]();
  live.proceed();
  expect(currentView(getHistory())).toEqual({ kind: "new" });
});
test("an unchanged view asks nothing and each registration has its own lifetime", () => {
  const ask = vi.fn<(proceed: () => void) => void>();
  const remove = blockViewChange(ask);
  release.push(remove, blockViewChange(ask));
  goBack();
  showView({ kind: "new" });
  expect(ask).not.toHaveBeenCalled();
  showView({ kind: "session", id: "s" });
  ask.mock.calls[0]![0]();
  expect(ask).toHaveBeenCalledTimes(2);
  remove();
  ask.mock.calls[1]![0]();
  expect(currentView(getHistory())).toEqual({ kind: "new" });
  showView({ kind: "session", id: "s" });
  expect(ask).toHaveBeenCalledTimes(3);
  ask.mock.calls[2]![0]();
  expect(currentView(getHistory())).toEqual({ kind: "session", id: "s" });
});
