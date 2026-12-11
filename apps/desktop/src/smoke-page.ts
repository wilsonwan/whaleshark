/*
  The smoke check's side in the page. It runs in the preload's isolated world, in an app
  connected to a real server on a temporary data folder. It rejects when the shell does not
  render with its window controls, a bundled font does not load, the canvas does not follow the
  system colour scheme, the Connections button does not reach "Connected to" a machine name, the
  sidebar does not show "No sessions yet", or a row from the web app's sample set shows. Then it
  opens the Add project dialog from the sidebar, types the path of the smoke run's
  `smoke-project` folder, adds it, and rejects unless the Projects page then shows a row named
  `smoke-project`. The preload fails the run on any content security policy violation.
*/

export interface SmokeChannel {
  /** Asks the main process to switch the system colour scheme. */
  setColorScheme(scheme: "light" | "dark"): Promise<void>;
  /** The path of the folder to add as a project. */
  projectFolder(): Promise<string>;
}

/** The name of the folder the smoke check adds as a project. */
export const smokeProjectName = "smoke-project";

/** The canvas colour the app must show in each system scheme. */
export const expectedCanvas = {
  light: "rgb(255, 255, 255)",
  dark: "rgb(16, 18, 22)",
} as const;

export const bundledFonts = ["Geist Variable", "Geist Mono Variable"] as const;

/** A session row from the web app's sample set, which the desktop app must not show. */
export const sampleRowTitle = "Release checklist v0.0.1";

function until(condition: () => boolean, what: string, timeoutMs = 10_000) {
  return new Promise<void>((resolve, reject) => {
    const started = performance.now();
    function poll() {
      if (condition()) resolve();
      else if (performance.now() - started > timeoutMs) reject(new Error(`Timed out: ${what}`));
      else requestAnimationFrame(poll);
    }
    poll();
  });
}

/** The shell's parts the smoke check waits for. */
export function shellRendered(root: ParentNode) {
  const named = (label: string) => root.querySelector(`[aria-label="${label}"]`) !== null;
  const text = root.querySelector('main[aria-label="Main"]')?.textContent ?? "";
  return (
    root.querySelector('aside[aria-label="Sidebar"]') !== null &&
    text.includes("No session open") &&
    named("Minimise") &&
    (named("Maximise") || named("Restore")) &&
    named("Close")
  );
}

/** The Connections button's state in words, or null while it is missing. */
export function connectionText(root: ParentNode): string | null {
  const label = root
    .querySelector('aside[aria-label="Sidebar"] button[aria-label^="Connections: "]')
    ?.getAttribute("aria-label");
  return label ? label.slice("Connections: ".length) : null;
}

/** Whether the Connections button says it is connected to a machine by name. */
export function connectedToMachine(root: ParentNode): boolean {
  return /^Connected to \S/.test(connectionText(root) ?? "");
}

/** Whether the sidebar's list area says there are no sessions. */
export function noSessionsShown(root: ParentNode): boolean {
  return (
    root.querySelector('aside[aria-label="Sidebar"]')?.textContent?.includes("No sessions yet") ??
    false
  );
}

/** Whether any session row shows, or the title of a row from the sample set. */
export function sampleRowsShown(root: ParentNode): boolean {
  const rows = root.querySelectorAll('ul[aria-label="Sessions"] li, ul[aria-label="Needs you"] li');
  const text = root.querySelector('aside[aria-label="Sidebar"]')?.textContent ?? "";
  return rows.length > 0 || text.includes(sampleRowTitle);
}

/** The open dialog whose title is the given text, if any. */
export function dialogTitled(root: ParentNode, title: string): HTMLElement | null {
  for (const dialog of root.querySelectorAll<HTMLElement>('[role="dialog"]')) {
    const label = dialog.getAttribute("aria-labelledby");
    const heading = label ? dialog.ownerDocument.getElementById(label) : null;
    if (heading?.textContent === title) return dialog;
  }
  return null;
}

/** The sidebar's Add project button, if it shows. */
export function addProjectButton(root: ParentNode): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(
    'aside[aria-label="Sidebar"] button[aria-label="Add project"]',
  );
}

/** The Add project dialog's own Add project button, if the dialog is open. */
export function addButtonIn(dialog: ParentNode): HTMLButtonElement | null {
  return (
    [...dialog.querySelectorAll<HTMLButtonElement>("button")].find(
      (button) => button.textContent === "Add project",
    ) ?? null
  );
}

/** Whether the settings window shows the Projects page with a row of the given name. */
export function projectRowShown(root: ParentNode, name: string): boolean {
  const page = dialogTitled(root, "Projects");
  if (!page) return false;
  for (const group of page.querySelectorAll("section[aria-labelledby]")) {
    const heading = page.ownerDocument.getElementById(group.getAttribute("aria-labelledby")!);
    if (heading?.textContent !== "Projects") continue;
    return [...group.querySelectorAll("span")].some((span) => span.textContent === name);
  }
  return false;
}

/**
  Types text into a field of the page. The check runs in the preload's isolated world, so the
  page's own handlers see the change as they see typing: an input event on a new value.
*/
function typeInto(field: HTMLInputElement, text: string) {
  field.focus();
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** Adds the smoke run's folder as a project through the Add project dialog. */
export async function checkAddProject(channel: SmokeChannel) {
  const folder = await channel.projectFolder();
  if (!folder.endsWith(`/${smokeProjectName}`)) {
    throw new Error(`The smoke check got no ${smokeProjectName} folder, but "${folder}"`);
  }
  await until(() => addProjectButton(document) !== null, "the sidebar's Add project button");
  addProjectButton(document)!.click();
  await until(() => dialogTitled(document, "Add project") !== null, "the Add project dialog");
  const dialog = dialogTitled(document, "Add project")!;
  const field = dialog.querySelector<HTMLInputElement>("input");
  if (!field) throw new Error("The Add project dialog has no folder field");
  typeInto(field, folder);
  await until(() => {
    const button = addButtonIn(dialog);
    return button !== null && !button.disabled;
  }, "the Add project button to take the typed folder");
  addButtonIn(dialog)!.click();
  try {
    await until(
      () => projectRowShown(document, smokeProjectName),
      `the Projects page to show a row named ${smokeProjectName}`,
    );
  } catch (error) {
    const said = dialog.querySelector('[role="alert"]')?.textContent;
    if (!said) throw error;
    throw new Error(`Adding ${folder} failed: ${said}`, { cause: error });
  }
}

export async function checkShell(channel: SmokeChannel) {
  // The window controls show only when the web app accepts the preload's desktop interface.
  await until(() => shellRendered(document), "the shell and its window controls to render");
  for (const family of bundledFonts) {
    const faces = await document.fonts.load(`16px "${family}"`, "Whaleshark");
    if (!faces.some((face) => face.status === "loaded")) {
      throw new Error(`${family} did not load from the bundle`);
    }
  }
  for (const scheme of ["light", "dark"] as const) {
    await channel.setColorScheme(scheme);
    await until(
      () => matchMedia(`(prefers-color-scheme: ${scheme})`).matches,
      `the system scheme to become ${scheme}`,
    );
    const canvas = getComputedStyle(document.documentElement).backgroundColor;
    if (canvas !== expectedCanvas[scheme]) {
      throw new Error(`In ${scheme}, the canvas is ${canvas}, not ${expectedCanvas[scheme]}`);
    }
  }
  await until(
    () => connectedToMachine(document),
    `the Connections button to say "Connected to" a machine, not "${connectionText(document)}"`,
  );
  await until(() => noSessionsShown(document), 'the sidebar to show "No sessions yet"');
  if (sampleRowsShown(document)) throw new Error("A row from the sample set is shown");
  await checkAddProject(channel);
}
