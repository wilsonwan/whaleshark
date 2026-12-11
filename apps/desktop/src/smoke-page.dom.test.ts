import { expect, test } from "vite-plus/test";
import {
  connectedToMachine,
  connectionText,
  noSessionsShown,
  sampleRowsShown,
  sampleRowTitle,
  shellRendered,
} from "./smoke-page";

function page(html: string) {
  const root = document.createElement("div");
  root.innerHTML = html;
  return root;
}

const sidebar = (inner: string) => `<aside aria-label="Sidebar">${inner}</aside>`;
const button = (text: string) => `<button aria-label="Connections: ${text}">${text}</button>`;

test("the smoke check waits for the shell and its window controls", () => {
  const controls =
    '<button aria-label="Minimise"></button><button aria-label="Maximise"></button><button aria-label="Close"></button>';
  const main = '<main aria-label="Main">No session open</main>';
  expect(shellRendered(page(sidebar("") + main + controls))).toBe(true);
  expect(shellRendered(page(sidebar("") + main))).toBe(false);
  expect(shellRendered(page(main + controls))).toBe(false);
});

test("the smoke check reads the Connections button, and waits for a machine's name", () => {
  expect(connectionText(page(sidebar("")))).toBeNull();
  expect(connectionText(page(sidebar(button("Connecting"))))).toBe("Connecting");
  expect(connectedToMachine(page(sidebar(button("Connected to forge"))))).toBe(true);
  expect(connectedToMachine(page(sidebar(button("Connected"))))).toBe(false);
  expect(connectedToMachine(page(sidebar(button("Server not running"))))).toBe(false);
  expect(connectedToMachine(page(button("Connected to forge")))).toBe(false);
});

test("the smoke check sees No sessions yet, and any row from the sample set", () => {
  expect(noSessionsShown(page(sidebar("<p>No sessions yet</p>")))).toBe(true);
  expect(noSessionsShown(page(sidebar("")))).toBe(false);
  expect(sampleRowsShown(page(sidebar("<p>No sessions yet</p>")))).toBe(false);
  const row = `<ul aria-label="Sessions"><li><button aria-label="${sampleRowTitle}, whaleshark, Idle">${sampleRowTitle}</button></li></ul>`;
  expect(sampleRowsShown(page(sidebar(row)))).toBe(true);
  const needsYou = '<ul aria-label="Needs you"><li><button></button></li></ul>';
  expect(sampleRowsShown(page(sidebar(needsYou)))).toBe(true);
});
