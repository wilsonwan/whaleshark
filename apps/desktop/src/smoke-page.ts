/*
  The smoke check's side in the page. It runs in the preload's isolated world, in an app
  connected to a real server on a temporary data folder. It rejects when the shell does not
  render with its window controls, a bundled font does not load, the canvas does not follow the
  system colour scheme, or the Connections button does not reach "Connected to" a machine name.
  Then it starts the smoke run's `smoke-session` project's first session through the New session
  view and follows it, and it opens the Add project dialog from the sidebar, types the path of the smoke run's
  `smoke-project` folder, adds it, and rejects unless the Projects page then shows a row named
  `smoke-project`. Last, it opens the Dictation page of the settings window and rejects unless it
  lists the server's models. The preload fails the run on any content security policy violation.
*/

export interface SmokeChannel {
  /** Asks the main process to switch the system colour scheme. */
  setColorScheme(scheme: "light" | "dark"): Promise<void>;
  /** The path of the folder to add as a project. */
  projectFolder(): Promise<string>;
}

/** The name of the folder the smoke check adds as a project. */
export const smokeProjectName = "smoke-project";

export const smokeSessionName = "smoke-session";

export const approvalCommand = "pnpm install";

const sessionStates = ["Idle", "Working", "Done", "Stopped", "Error"] as const;
const sessionRowLabel = new RegExp(
  `^New session, ${smokeSessionName}, (${sessionStates.join("|")})$`,
);

/** The canvas colour the app must show in each system scheme. */
export const expectedCanvas = {
  light: "rgb(255, 255, 255)",
  dark: "rgb(16, 18, 22)",
} as const;

export const bundledFonts = ["Geist Variable", "Geist Mono Variable"] as const;

/** A session row from the web app's sample set, which the desktop app must not show. */
export const sampleRowTitle = "Release checklist v0.0.1";

function until(condition: () => boolean, what: string | (() => string), timeoutMs = 10_000) {
  return new Promise<void>((resolve, reject) => {
    const started = performance.now();
    function poll() {
      let met: boolean;
      try {
        met = condition();
      } catch (error) {
        reject(error);
        return;
      }
      if (met) resolve();
      else if (performance.now() - started > timeoutMs)
        reject(new Error(`Timed out: ${typeof what === "string" ? what : what()}`));
      else requestAnimationFrame(poll);
    }
    poll();
  });
}

/** The shell's parts the smoke check waits for. */
export function shellRendered(root: ParentNode) {
  const named = (label: string) => root.querySelector(`[aria-label="${label}"]`) !== null;
  return (
    root.querySelector('aside[aria-label="Sidebar"]') !== null &&
    root.querySelector('main[aria-label="Main"] [data-view="new-session"]') !== null &&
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

export function newSessionButton(root: ParentNode): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(
    'aside[aria-label="Sidebar"] button[aria-label="New session"]',
  );
}

export function pickerText(root: ParentNode, label: "Project" | "Agent"): string | null {
  const picker = root.querySelector(
    `main[aria-label="Main"] [data-view="new-session"] [role="combobox"][aria-label="${label}"]`,
  );
  return picker ? (picker.textContent ?? "") : null;
}

export function modePicker(root: ParentNode, view: "new-session" | "session"): HTMLElement | null {
  return root.querySelector<HTMLElement>(
    `main[aria-label="Main"] [data-view="${view}"] [role="combobox"][aria-label="Permission mode"]`,
  );
}

/** What the picker shows, or null while it is missing or busy switching. */
export function modePickerText(root: ParentNode, view: "new-session" | "session"): string | null {
  const picker = modePicker(root, view);
  return picker && picker.getAttribute("aria-busy") !== "true" ? (picker.textContent ?? "") : null;
}

/** The option of the open list whose name starts with the label, if any. */
export function optionNamed(root: ParentNode, label: string): HTMLElement | null {
  const options = root.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]');
  return [...options].find((option) => option.textContent?.startsWith(label)) ?? null;
}

export function panelTitle(root: ParentNode): string | null {
  for (const section of root.querySelectorAll<HTMLElement>(
    'main[aria-label="Main"] [data-view="session"] section[aria-labelledby]',
  )) {
    const heading = section.ownerDocument.getElementById(section.getAttribute("aria-labelledby")!);
    if (heading?.tagName === "H2") return heading.textContent;
  }
  return null;
}

/** The button of the approvals panel with exactly this text, once its request is loaded. */
export function panelButton(root: ParentNode, text: string): HTMLButtonElement | null {
  const buttons = root.querySelectorAll<HTMLButtonElement>(
    'main[aria-label="Main"] [data-view="session"] section[aria-labelledby] button',
  );
  return [...buttons].find((button) => button.textContent === text) ?? null;
}

export function ranCount(root: ParentNode, command: string): number {
  return conversationParts(root, "button").filter((line) =>
    line.getAttribute("aria-label")?.startsWith(`Ran ${command}`),
  ).length;
}

export function sessionRowCount(root: ParentNode): number {
  return root.querySelectorAll(
    'aside[aria-label="Sidebar"] ul[aria-label="Sessions"] li, aside[aria-label="Sidebar"] ul[aria-label="Needs you"] li',
  ).length;
}

export function smokeSessionRow(root: ParentNode): HTMLButtonElement | null {
  const rows = root.querySelectorAll<HTMLButtonElement>(
    'aside[aria-label="Sidebar"] ul[aria-label="Sessions"] button[aria-label]',
  );
  return [...rows].find((row) => sessionRowLabel.test(row.getAttribute("aria-label")!)) ?? null;
}

export function smokeSessionState(root: ParentNode): string | null {
  const label = smokeSessionRow(root)?.getAttribute("aria-label");
  return label ? (sessionRowLabel.exec(label)?.[1] ?? null) : null;
}

export function onlySmokeSessionShown(root: ParentNode): boolean {
  return sessionRowCount(root) === 1 && smokeSessionRow(root) !== null;
}

export function sampleRowShown(root: ParentNode): boolean {
  const text = root.querySelector('aside[aria-label="Sidebar"]')?.textContent ?? "";
  return text.includes(sampleRowTitle);
}

const conversationSelector = 'section[aria-label="Conversation"]';

function conversationParts(root: ParentNode, selector: string): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(`${conversationSelector} ${selector}`)];
}

function follows(later: Node, earlier: Node): boolean {
  return (earlier.compareDocumentPosition(later) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0;
}

/** What the conversation lacks of a finished `default` turn, or null when it shows all of it. */
export function defaultTurnMissing(root: ParentNode): string | null {
  const user = conversationParts(root, 'article[aria-label="You"]').find((message) =>
    message.textContent?.includes("default"),
  );
  if (!user) return "the user message `default`";
  if (conversationParts(root, 'button[aria-label="Thought"]').length === 0)
    return "a thinking line";
  if (
    !conversationParts(root, "button").some((line) =>
      line.getAttribute("aria-label")?.startsWith("Ran pnpm test"),
    )
  ) {
    return "a command tool line";
  }
  const edit = conversationParts(root, "article").find((card) =>
    /^Edited \d+ files?$/.test(card.getAttribute("aria-label") ?? ""),
  );
  if (!edit) return "an edit card group";
  const closing = conversationParts(root, 'article[aria-label="Fake agent"]').at(-1);
  if (!closing || !follows(closing, edit)) return "the closing agent message after the edit";
  return null;
}

export function replyStreaming(root: ParentNode): boolean {
  const slow = conversationParts(root, 'article[aria-label="You"]').findLast((message) =>
    message.textContent?.includes("slow"),
  );
  if (!slow) return false;
  return conversationParts(root, 'article[aria-label="Fake agent"]').some(
    (message) => follows(message, slow) && message.textContent?.includes("Working"),
  );
}

export function stoppedShown(root: ParentNode): boolean {
  return conversationParts(root, 'article[aria-label="Stopped"]').length > 0;
}

export function messageField(root: ParentNode): HTMLTextAreaElement | null {
  return root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
}

export function sendButton(root: ParentNode): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
}

export function stopButton(root: ParentNode): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>('button[aria-label="Stop"]');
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

export function settingsPageButton(root: ParentNode, title: string): HTMLButtonElement | null {
  const buttons = root.querySelectorAll<HTMLButtonElement>(
    '[role="dialog"] nav[aria-label="Settings pages"] button',
  );
  return [...buttons].find((button) => button.textContent === title) ?? null;
}

export function dictationModels(root: ParentNode): string[] {
  const page = dialogTitled(root, "Dictation");
  if (!page) return [];
  const radios = page.querySelectorAll('[role="radiogroup"][aria-label="Model"] [role="radio"]');
  return [...radios].map((radio) => {
    const name = radio.getAttribute("aria-labelledby");
    return (name ? page.ownerDocument.getElementById(name)?.textContent : null) ?? "";
  });
}

export async function checkDictation() {
  await until(
    () => settingsPageButton(document, "Dictation") !== null,
    "the settings window's Dictation page button",
  );
  settingsPageButton(document, "Dictation")!.click();
  await until(
    () => dictationModels(document).length > 0,
    "the Dictation page to list the server's models",
  );
}

/**
  Types text into a field of the page. The check runs in the preload's isolated world, so the
  page's own handlers see the change as they see typing: an input event on a new value.
*/
function typeInto(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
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

const turnTimeoutMs = 30_000;

/** Base UI's Select opens on a mouse button going down, and takes an option on a press that began on it. */
export async function choose(picker: HTMLElement, label: string) {
  picker.focus();
  picker.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }),
  );
  picker.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, button: 0 }));
  await until(
    () => picker.getAttribute("aria-expanded") === "true" && optionNamed(document, label) !== null,
    `the option ${label} to be listed`,
  );
  const option = optionNamed(document, label)!;
  option.dispatchEvent(
    new PointerEvent("pointerdown", { bubbles: true, button: 0, pointerType: "mouse" }),
  );
  option.click();
  await until(
    () => picker.getAttribute("aria-expanded") === "false",
    `the list to close after choosing ${label}`,
  );
}

async function chooseMode(view: "new-session" | "session", label: string) {
  await until(
    () => modePickerText(document, view) !== null,
    `the ${view} view's Permission mode picker`,
  );
  await choose(modePicker(document, view)!, label);
  await until(
    () => modePickerText(document, view)?.includes(label) === true,
    () => `the Permission mode picker to show ${label}, not "${modePickerText(document, view)}"`,
  );
}

async function answerInPanel(title: string, button: string) {
  await until(
    () => panelTitle(document) === title && panelButton(document, button) !== null,
    () => `the approvals panel to show "${title}" with ${button}, not "${panelTitle(document)}"`,
    turnTimeoutMs,
  );
  panelButton(document, button)!.click();
  await until(() => panelTitle(document) === null, `the panel "${title}" to go`, turnTimeoutMs);
}

async function sendFromComposer(text: string) {
  await until(() => messageField(document) !== null, "the composer's message field");
  typeInto(messageField(document)!, text);
  await until(() => {
    const send = sendButton(document);
    return send !== null && !send.disabled;
  }, `the Send button to take ${text}`);
  sendButton(document)!.click();
}

export async function checkSession() {
  await until(() => newSessionButton(document) !== null, "the sidebar's New session button");
  newSessionButton(document)!.click();
  await until(
    () => pickerText(document, "Project")?.includes(smokeSessionName) === true,
    () =>
      `the project picker to show ${smokeSessionName}, not "${pickerText(document, "Project")}"`,
  );
  await until(
    () => pickerText(document, "Agent")?.includes("Fake agent") === true,
    () => `the agent picker to show Fake agent, not "${pickerText(document, "Agent")}"`,
  );
  await chooseMode("new-session", "Ask for everything");
  await sendFromComposer("default");
  await answerInPanel("Trust this folder?", "Trust");
  await until(() => onlySmokeSessionShown(document), "the sidebar to show only the smoke session");
  await until(
    () => smokeSessionState(document) === "Done",
    "the smoke session to be done",
    turnTimeoutMs,
  );
  await until(
    () => defaultTurnMissing(document) === null,
    () => `the conversation to show ${defaultTurnMissing(document)}`,
    turnTimeoutMs,
  );
  await sendFromComposer("approval");
  await answerInPanel("Run a command", "Allow once");
  await until(
    () => ranCount(document, approvalCommand) === 1 && smokeSessionState(document) === "Done",
    "the approved command to run and the smoke session to be done",
    turnTimeoutMs,
  );
  await chooseMode("session", "Full access");
  await sendFromComposer("approval");
  await until(
    () => {
      if (panelTitle(document) !== null) {
        throw new Error(`In Full access, the panel asked "${panelTitle(document)}"`);
      }
      return ranCount(document, approvalCommand) === 2 && smokeSessionState(document) === "Done";
    },
    "the command to run without a request and the smoke session to be done",
    turnTimeoutMs,
  );
  await sendFromComposer("slow");
  await until(() => replyStreaming(document), "the slow reply to start streaming", turnTimeoutMs);
  await until(() => stopButton(document) !== null, "the Stop button");
  stopButton(document)!.click();
  await until(() => stoppedShown(document), 'the conversation to show "Stopped"');
  await until(() => smokeSessionState(document) === "Stopped", "the smoke session to be stopped");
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
  if (sampleRowShown(document)) throw new Error("A row from the sample set is shown");
  await checkSession();
  await checkAddProject(channel);
  await checkDictation();
}
