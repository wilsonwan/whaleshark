import { expect, test } from "vite-plus/test";
import { inspectColour, visibleUses } from "./colour-roles";

test("the closest themed surface determines derived row and control colours", () => {
  const sidebar = document.createElement("aside");
  sidebar.className = "bg-window text-primary";
  const row = document.createElement("button");
  sidebar.append(row);
  row.className = "bg-chosen text-primary";
  expect(inspectColour(row)).toBe("selection");
  row.className = "bg-accent-soft";
  expect(inspectColour(row)).toBe("accent");
  row.className = "bg-hover";
  expect(inspectColour(row)).toBe("background");
  sidebar.className = "bg-sheet";
  row.className = "bg-chosen";
  expect(inspectColour(row)).toBe("surface");
  row.className = "bg-control border border-line-strong";
  row.getBoundingClientRect = () => new DOMRect(0, 0, 100, 40);
  expect(inspectColour(row, 50, 20)).toBe("surface");
  expect(inspectColour(row, 1, 20)).toBe("border");
  sidebar.dataset.themeEditor = "";
  expect(inspectColour(row)).toBeUndefined();
});

test("inherited text and blended message colours have roles independent of literal colours", () => {
  const page = document.createElement("main");
  page.className = "bg-sheet text-muted";
  const paragraph = document.createElement("p");
  paragraph.textContent = "Hello";
  page.append(paragraph);
  expect(inspectColour(paragraph)).toBe("text");
  page.className = "text-accent";
  expect(inspectColour(paragraph)).toBe("accent");
  page.className = "bg-user-msg";
  expect(inspectColour(page)).toBe("accent");
  paragraph.style.color = "#123456";
  page.style.setProperty("--accent", "#123456");
  expect(inspectColour(paragraph)).toBeUndefined();
  paragraph.style.color = "var(--text-subtle)";
  expect(inspectColour(paragraph)).toBe("text");
});

test("closed sidebar sections still show their labels in both directions", ({ onTestFinished }) => {
  const section = document.createElement("div");
  document.body.append(section);
  onTestFinished(() => section.remove());
  section.dataset.closed = "";
  const trigger = document.createElement("button");
  trigger.className = "text-muted hover:bg-hover";
  const label = document.createElement("span");
  label.textContent = "Earlier";
  const hidden = document.createElement("div");
  hidden.hidden = true;
  hidden.textContent = "Old session";
  trigger.append(label);
  section.append(trigger, hidden);
  for (const node of [label, hidden]) node.getBoundingClientRect = () => new DOMRect(5, 5, 80, 20);
  expect(inspectColour(label)).toBe("text");
  expect(inspectColour(hidden)).toBeUndefined();
  expect(visibleUses("text")).toHaveLength(1);
});

test("an approval border leaves the card surface and inherited title editable", ({
  onTestFinished,
}) => {
  const card = document.createElement("div");
  card.className = "border border-appr-border bg-fill";
  const title = document.createElement("span");
  title.textContent = "Trust this folder?";
  card.append(title);
  document.body.append(card);
  onTestFinished(() => card.remove());
  card.getBoundingClientRect = () => new DOMRect(0, 0, 180, 100);
  title.getBoundingClientRect = () => new DOMRect(10, 10, 140, 20);
  expect(inspectColour(card, 1, 50)).toBeUndefined();
  expect(inspectColour(card, 12, 60)).toBe("surface");
  expect(inspectColour(title, 50, 20)).toBe("text");
  expect(visibleUses("surface")).toHaveLength(1);
  expect(visibleUses("text")).toHaveLength(1);
  expect(visibleUses("border")).toHaveLength(0);
});
