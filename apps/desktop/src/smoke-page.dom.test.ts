import { expect, test } from "vite-plus/test";
import { sampleRowTitle, sessionsRendered } from "./smoke-page";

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
