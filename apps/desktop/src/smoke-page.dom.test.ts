import { expect, test } from "vite-plus/test";
import {
  aboutVersion,
  backgroundHoldShown,
  queueRow,
  requestTitle,
  completedWorktreeRow,
  defaultTurnMissing,
  onlySmokeSessionShown,
  popup,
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
const rowOf = (label: string) =>
  `<li><button data-row-id="1" aria-label="${label}">${label}</button></li>`;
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
  expect(sessionRowCount(page(sidebar(other)))).toBe(2);
  expect(sampleRowShown(page(sidebar(other)))).toBe(true);
  expect(sampleRowShown(only)).toBe(false);
});

const conversation = (inner: string) => `<section aria-label="Conversation">${inner}</section>`;
const article = (label: string, text: string) => `<article aria-label="${label}">${text}</article>`;
const changed = (heading: string) => `<article><button>${heading}</button></article>`;
const defaultTurn = [
  article("You", "default"),
  '<button aria-label="Reasoning summary">Reasoning summary</button>',
  '<button aria-label="Ran pnpm test">pnpm test</button>',
  "<article><button><span>Edit</span><span>a.ts</span></button></article>",
  article("Fake agent", "Done."),
  changed("2 files changed"),
];

test("the smoke check needs the line of the secret before the hash in the last reply", () => {
  const line = "<article><span>You gave a secret</span></article>";
  const reply = article("Fake agent", "<div data-body>SHA-256 of the secret: abc</div>");
  const later = article("Fake agent", "<div data-body>Other</div>");
  const check = (body: string) => secretProvided(page(conversation(body)), "abc");
  expect(check(line + reply)).toBe(true);
  expect(check(reply + line)).toBe(false);
  expect(check(line + reply + later)).toBe(false);
  expect(check(line.replace("gave", "did not give") + reply)).toBe(false);
  const held = smokeLabel(
    "Working, working in the background: pnpm build in the background, pinned",
  );
  expect(smokeSessionState(page(sidebar(sessionsList(held))))).toBe("Working");
});

test("the smoke check says what a finished default turn still lacks", () => {
  expect(defaultTurnMissing(page(conversation(defaultTurn.join(""))))).toBeNull();
  const without = (index: number) => defaultTurn.filter((_, at) => at !== index).join("");
  expect(defaultTurnMissing(page(conversation(without(0))))).toMatch(/user message/);
  expect(defaultTurnMissing(page(conversation(without(1))))).toMatch(/reasoning/);
  expect(defaultTurnMissing(page(conversation(without(2))))).toMatch(/command/);
  expect(defaultTurnMissing(page(conversation(without(3))))).toMatch(/edit line/);
  expect(defaultTurnMissing(page(conversation(without(4))))).toMatch(/closing/);
  expect(defaultTurnMissing(page(conversation(without(5))))).toMatch(/changed files/);
  const moved = (at: number, to: number) => {
    const parts = defaultTurn.filter((_, index) => index !== at);
    parts.splice(to, 0, defaultTurn[at]!);
    return defaultTurnMissing(page(conversation(parts.join(""))));
  };
  expect(moved(4, 0)).toMatch(/closing/);
  expect(moved(5, 3)).toMatch(/changed files/);
  expect(defaultTurnMissing(page(defaultTurn.join("")))).toMatch(/user message/);
  const one = [...defaultTurn.slice(0, 5), changed("1 file changed")].join("");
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

test("the smoke check wants the version as About shows it, for an own build, a release and a nightly", () => {
  expect(aboutVersion("0.0.1+3c6ae10395f8")).toBe("Version 0.0.1, own build (3c6ae10395f8) · ");
  expect(aboutVersion("0.0.1")).toBe("Version 0.0.1 · ");
  expect(aboutVersion("0.0.1-nightly.20261222.1")).toBe("Version 0.0.1-nightly.20261222.1 · ");
});

test("the smoke check takes a popup for open while its closing animation still waits for a frame", () => {
  const shown = (state: string) =>
    popup(
      page(`<div role="dialog" aria-label="Agent and model" ${state}></div>`),
      "Agent and model",
    );
  expect(shown("data-open")).not.toBeNull();
  expect(shown("data-open data-ending-style")).not.toBeNull();
  expect(shown("data-closed data-ending-style")).toBeNull();
});

test("the session shows the request heading, background hold and only expanded queue rows", () => {
  const root = page(`<main aria-label="Main"><div data-view="session">
    ${conversation("<button>Show request</button>")}
    <div data-activity>In the background: pnpm build in the background until 10:30</div>
    <section data-request-card aria-labelledby="title"><h2><span id="title">Trust this folder?</span><button>Next</button></h2></section>
    <div hidden><ul aria-label="Queued messages"><li data-kind="follow-up">default</li></ul></div>
  </div></main>`);
  expect(requestTitle(root)).toBe("Trust this folder?");
  expect(backgroundHoldShown(root)).toBe(true);
  expect(queueRow(root, "follow-up")).toBeNull();
  root.querySelector("[hidden]")!.removeAttribute("hidden");
  expect(queueRow(root, "follow-up")?.textContent).toBe("default");
  root.querySelector("[data-activity]")!.remove();
  expect(backgroundHoldShown(root)).toBe(false);
});
