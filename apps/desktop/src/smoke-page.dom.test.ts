import { expect, test } from "vite-plus/test";
import {
  addButtonIn,
  addProjectButton,
  connectedToMachine,
  dialogTitled,
  projectRowShown,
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

test("the smoke check finds the Add project button, a dialog by its title, and its add button", () => {
  const root = page(
    sidebar('<button aria-label="Search"></button><button aria-label="Add project"></button>') +
      '<div role="dialog" aria-labelledby="t1"><h2 id="t1">Add project</h2>' +
      "<button>Cancel</button><button>Add project</button></div>",
  );
  document.body.append(root);
  try {
    expect(addProjectButton(root)?.getAttribute("aria-label")).toBe("Add project");
    const dialog = dialogTitled(root, "Add project");
    expect(dialog?.getAttribute("role")).toBe("dialog");
    expect(dialogTitled(root, "Projects")).toBeNull();
    expect(addButtonIn(dialog!)?.textContent).toBe("Add project");
    expect(addProjectButton(page('<button aria-label="Add project"></button>'))).toBeNull();
  } finally {
    root.remove();
  }
});

test("the smoke check sees a project's row on the Projects page", () => {
  const projects = (rows: string) =>
    '<div role="dialog" aria-labelledby="t2"><h2 id="t2">Projects</h2>' +
    '<section aria-labelledby="g1"><h3 id="g1">Projects</h3><div>' +
    rows +
    "</div></section></div>";
  const row = (name: string) =>
    `<div><span>${name}</span><span><span>/tmp/x/${name}</span></span></div>`;
  for (const [html, shown] of [
    [projects(row("smoke-project")), true],
    [projects(row("other")), false],
    [projects(row("smoke-project-2")), false],
    [
      `<div role="dialog" aria-labelledby="t3"><h2 id="t3">General</h2>${row("smoke-project")}</div>`,
      false,
    ],
  ] as const) {
    const root = page(html);
    document.body.append(root);
    try {
      expect(projectRowShown(root, "smoke-project")).toBe(shown);
    } finally {
      root.remove();
    }
  }
});
