import { expect, test } from "vite-plus/test";
import {
  conversation,
  firstOnScreen,
  sampleRowTitle,
  sessionRow,
  sessionsRendered,
  timelineItems,
  toolCallsRendered,
} from "./smoke-page";

function page(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

const needsYou =
  '<ul aria-label="Needs you"><li><button aria-label="Ask, p, Needs you: Approval"></button></li></ul>';
const sessions = `<ul aria-label="Sessions"><li><button aria-label="${sampleRowTitle}, whaleshark, Idle"></button></li></ul>`;

test("the smoke check waits for the Needs you block and a sample session row", () => {
  expect(sessionsRendered(page(needsYou + sessions))).toBe(true);
  expect(sessionsRendered(page(sessions))).toBe(false);
  expect(sessionsRendered(page(needsYou))).toBe(false);
  expect(sessionsRendered(page('<ul aria-label="Needs you"></ul>' + sessions))).toBe(false);
});

test("the smoke check finds a sample session's row, the timeline's items and the first on screen", () => {
  const root = page(
    `${sessions}<section aria-label="Conversation"><article>one</article><article>two</article></section>`,
  );
  expect(sessionRow(root, sampleRowTitle)?.tagName).toBe("BUTTON");
  expect(sessionRow(root, "Missing")).toBeUndefined();
  expect(timelineItems(root).map((item) => item.textContent)).toEqual(["one", "two"]);
  const region = conversation(root)!;
  const [first, second] = timelineItems(root);
  region.getBoundingClientRect = () => ({ top: 100 }) as DOMRect;
  first!.getBoundingClientRect = () => ({ bottom: 90 }) as DOMRect;
  second!.getBoundingClientRect = () => ({ bottom: 200 }) as DOMRect;
  expect(firstOnScreen(region)).toBe(second);
});

test("the smoke check finds a Needs you row, and counts tool lines and highlighted diffs", () => {
  expect(sessionRow(page(needsYou), "Ask")?.tagName).toBe("BUTTON");
  const root = page(
    `<section aria-label="Conversation"><article><button aria-expanded="false"></button></article><article><div><button aria-expanded="true"></button><div data-highlighted><div data-line="added"></div></div></div></article></section>`,
  );
  expect(toolCallsRendered(root)).toEqual({ lines: 2, highlightedDiffs: 1 });
  expect(toolCallsRendered(page(""))).toEqual({ lines: 0, highlightedDiffs: 0 });
});
