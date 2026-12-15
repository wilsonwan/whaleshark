import { expect, test } from "vite-plus/test";
import {
  completedWorktreeRow,
  defaultTurnMissing,
  onlySmokeSessionShown,
  sampleRowShown,
  sampleRowTitle,
  sessionRowCount,
  smokeSessionState,
  secretProvided,
} from "./smoke-page";

function page(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

const sidebar = (inner: string) => `<aside aria-label="Sidebar">${inner}</aside>`;
const rowOf = (label: string) => `<li><button aria-label="${label}">${label}</button></li>`;
const sessionsList = (...labels: string[]) =>
  `<ul aria-label="Sessions">${labels.map(rowOf).join("")}</ul>`;
const smokeLabel = (state: string) => `New session, smoke-session, Fake agent, ${state}`;

test("the smoke check wants exactly the smoke session's row, and none from the sample set", () => {
  const only = page(sidebar(sessionsList(smokeLabel("Idle"))));
  expect(sessionRowCount(only)).toBe(1);
  expect(onlySmokeSessionShown(only)).toBe(true);
  expect(onlySmokeSessionShown(page(sidebar("<p>No sessions yet</p>")))).toBe(false);
  const other = sessionsList(smokeLabel("Idle"), `${sampleRowTitle}, whaleshark, Idle`);
  expect(onlySmokeSessionShown(page(sidebar(other)))).toBe(false);
  const needsYou = `<ul aria-label="Needs you">${rowOf("Other, whaleshark, Idle")}</ul>`;
  expect(sessionRowCount(page(sidebar(sessionsList(smokeLabel("Idle")) + needsYou)))).toBe(2);
  expect(sampleRowShown(page(sidebar(other)))).toBe(true);
  expect(sampleRowShown(only)).toBe(false);
});

const conversation = (inner: string) => `<section aria-label="Conversation">${inner}</section>`;
const article = (label: string, text: string) => `<article aria-label="${label}">${text}</article>`;
const defaultTurn = [
  article("You", "default"),
  '<button aria-label="Thought">Thought</button>',
  '<button aria-label="Ran pnpm test">pnpm test</button>',
  article("Edited 2 files", "a.ts b.ts"),
  article("Fake agent", "Done."),
];

test("the smoke check needs Provided before the hash in the last reply", () => {
  const line = article("Secret requested", "<span data-end>Provided</span>");
  const reply = article("Fake agent", "<div data-body>SHA-256 of the secret: abc</div>");
  const later = article("Fake agent", "<div data-body>Other</div>");
  const check = (body: string) => secretProvided(page(conversation(body)), "abc");
  expect(check(line + reply)).toBe(true);
  expect(check(reply + line)).toBe(false);
  expect(check(line + reply + later)).toBe(false);
  expect(check(line.replace("Provided", "Declined") + reply)).toBe(false);
  const held = smokeLabel(
    "Working, working in the background: pnpm build in the background, pinned",
  );
  expect(smokeSessionState(page(sidebar(sessionsList(held))))).toBe("Working");
});

test("the smoke check says what a finished default turn still lacks", () => {
  expect(defaultTurnMissing(page(conversation(defaultTurn.join(""))))).toBeNull();
  const without = (index: number) => defaultTurn.filter((_, at) => at !== index).join("");
  expect(defaultTurnMissing(page(conversation(without(0))))).toMatch(/user message/);
  expect(defaultTurnMissing(page(conversation(without(1))))).toMatch(/thinking/);
  expect(defaultTurnMissing(page(conversation(without(2))))).toMatch(/command/);
  expect(defaultTurnMissing(page(conversation(without(3))))).toMatch(/edit/);
  expect(defaultTurnMissing(page(conversation(without(4))))).toMatch(/closing/);
  const before = [defaultTurn[4], ...defaultTurn.slice(0, 4)].join("");
  expect(defaultTurnMissing(page(conversation(before)))).toMatch(/closing/);
  expect(defaultTurnMissing(page(defaultTurn.join("")))).toMatch(/user message/);
  const single = article("Edited 1 file", "a.ts");
  const one = [...defaultTurn.slice(0, 3), single, defaultTurn[4]].join("");
  expect(defaultTurnMissing(page(conversation(one)))).toBeNull();
});

test("only the selected session finishing satisfies the worktree smoke step", () => {
  const root = page(
    sidebar(`<button data-row-id="1" aria-label="${smokeLabel("Done")}"></button>
 <button data-row-id="2" aria-current="page" aria-label="${smokeLabel("Working")}"></button>`),
  );
  expect(completedWorktreeRow(root)).toBeUndefined();
  const second = root.querySelector('[data-row-id="2"]')!;
  second.setAttribute("aria-label", smokeLabel("Done"));
  expect(completedWorktreeRow(root)).toBe(second);
});
