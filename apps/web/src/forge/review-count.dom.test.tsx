import { act, screen } from "@testing-library/react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { showView } from "../history/history";
import { createMockSource } from "../sessions/mock";
import { renderApp } from "../test/app";
import { project } from "../test/sessions";
import { createMockForgeSource } from "./mock-source";
import { reviewCountEveryMs } from "./review-count";

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
const entry = () => screen.getByRole("button", { name: "Forge" });

function setup() {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  const source = createMockSource({ projects: [project("p1"), project("p2")], sessions: [] });
  const forges = new Map(["p1", "p2"].map((id) => [id, createMockForgeSource(id)]));
  const reads = vi.fn<(id: string) => void>();
  source.forge = (id) => {
    const forge = forges.get(id)!;
    return {
      ...forge,
      pullRequests: (p) => {
        reads(id);
        return forge.pullRequests(p);
      },
    };
  };
  renderApp({ source });
  return { reads };
}
let hidden = false;
function setHidden(value: boolean) {
  hidden = value;
  vi.spyOn(document, "hidden", "get").mockImplementation(() => hidden);
  document.dispatchEvent(new Event("visibilitychange"));
}

test("the Forge entry counts pull requests waiting for my review and reads seldom", async () => {
  const { reads } = setup();
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(entry().getAttribute("aria-description")).toBe("72 pull requests wait for your review");
  expect(reads.mock.calls).toEqual([["p1"], ["p2"]]);
  await act(async () =>
    showView({ kind: "forge", project: "", machine: "", tab: "pullRequests", all: "chosen" }),
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(reads).toHaveBeenCalledTimes(2);
  act(() => setHidden(true));
  await act(() => vi.advanceTimersByTimeAsync(reviewCountEveryMs * 3));
  expect(reads).toHaveBeenCalledTimes(2);
  act(() => setHidden(false));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(reads).toHaveBeenCalledTimes(4);
});
