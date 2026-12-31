import { expect, test } from "vite-plus/test";
import { inspectColour } from "./colour-roles";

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
