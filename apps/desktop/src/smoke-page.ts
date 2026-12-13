/*
  The smoke check's side in the page. It runs in the preload's isolated world, in an app
  connected to a real server on a temporary data folder. It rejects when the shell does not
  render with its window controls, a bundled font does not load, the canvas does not follow the
  system colour scheme, or the Connections button does not reach "Connected to" a machine name.
  Then it starts the smoke run's `smoke-session` project's first session through the New session
  view with the model "Fake large" at the thinking level "High", and rejects unless the reply
  names both. It sends `steps`, steers it with "left" and rejects unless a "Steering:" row shows,
  the message and its "Steered: left" reply follow, and the row goes. It follows the session
  through the default turn. It renames the session with F2, pins it, archives it and finds it in
  the Archived drawer with the count 1, and unarchives it, from the row menu. It follows the
  session through an approval and the mode switch. It sends `slow`, queues `default`
  with Alt+Enter, stops the reply, and rejects unless the "Follow-up:" row and the waiting line
  show and Send now runs `default`. It opens the context meter, presses Compact and rejects
  unless a "Compacted the conversation" line shows. It opens the Add project dialog from the
  sidebar, types the path of the smoke run's `smoke-project` folder, adds it, and rejects unless
  the Projects page then shows a row named `smoke-project`. It opens the Dictation page of the
  settings window and rejects unless it lists the server's models. Last, it saves a connection,
  which the run's stand-in `ssh` answers, and rejects unless the picker and the sidebar show that
  machine and then this computer again. The preload fails the run on any content security policy
  violation, which is the check that none of this caused one.
*/

export interface SmokeChannel {
  step: (name: string) => void;
  /** Asks the main process to switch the system colour scheme. */
  setColorScheme(scheme: "light" | "dark"): Promise<void>;
  /** The path of the folder to add as a project. */
  projectFolder(): Promise<string>;
}

/** The name of the folder the smoke check adds as a project. */
export const smokeProjectName = "smoke-project";

export const smokeSessionName = "smoke-session";

export const smokeAgentName = "Fake agent";

export const smokeTitle = "smoke renamed";

export const approvalCommand = "pnpm install";

const sessionStates = ["Idle", "Working", "Done", "Stopped", "Error"] as const;
const sessionRowLabel = new RegExp(
  `^(.+), ${smokeSessionName}, ${smokeAgentName}, (${sessionStates.join("|")})(?:, working in the background: pnpm build in the background)?(, unread)?(, pinned)?$`,
);

/** The canvas colour the app must show in each system scheme. */
export const expectedCanvas = {
  light: "rgb(255, 255, 255)",
  dark: "rgb(16, 18, 22)",
} as const;

export const bundledFonts = ["Geist Variable", "Geist Mono Variable"] as const;

/** A session row from the web app's sample set, which the desktop app must not show. */
export const sampleRowTitle = "Release checklist v0.0.1";

function until(
  condition: (remainingMs: number) => boolean,
  what: string | (() => string),
  timeoutMs = 10_000,
) {
  return new Promise<void>((resolve, reject) => {
    const deadline = performance.now() + timeoutMs;
    function poll() {
      let met: boolean;
      try {
        met = condition(deadline - performance.now());
      } catch (error) {
        reject(error);
        return;
      }
      if (met) resolve();
      else if (performance.now() > deadline)
        reject(new Error(`Timed out: ${typeof what === "string" ? what : what()}`));
      else setTimeout(poll, 10);
    }
    poll();
  });
}

export function waitForEmptyDownloads(read: () => string[]) {
  let entries: string[] = [];
  const failure = () => `Unexpected downloads: ${entries.join(", ")}`;
  return until(
    (remainingMs) => {
      if (remainingMs < 0) return false;
      entries = read();
      if (entries.length === 0) return true;
      if (
        remainingMs === 0 ||
        entries.length !== 1 ||
        !/^\.org\.chromium\.Chromium\.[A-Za-z0-9]+$/.test(entries[0]!)
      )
        throw new Error(failure());
      return false;
    },
    failure,
    5000,
  );
}

/** The shell's parts the smoke check waits for. */
export function shellRendered(root: ParentNode, client = false) {
  const named = (label: string) => root.querySelector(`[aria-label="${label}"]`) !== null;
  return (
    root.querySelector('aside[aria-label="Sidebar"]') !== null &&
    (client
      ? clientRendered(root)
      : root.querySelector('main[aria-label="Main"] [data-view="new-session"]') !== null) &&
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

export type View = "new-session" | "session";

/** A picker of the agent line, or of the New session view's row, by its label. */
export function viewPicker(root: ParentNode, view: View, label: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(
    `main[aria-label="Main"] [data-view="${view}"] [role="combobox"][aria-label="${label}"]`,
  );
}

/** What a picker shows, or null while it is missing, busy or disabled. */
export function viewPickerText(root: ParentNode, view: View, label: string): string | null {
  const picker = viewPicker(root, view, label);
  const ready =
    picker !== null &&
    picker.getAttribute("aria-busy") !== "true" &&
    !picker.hasAttribute("data-disabled");
  return ready ? (picker.textContent ?? "") : null;
}

export function modePicker(root: ParentNode, view: View): HTMLElement | null {
  return viewPicker(root, view, "Permission mode");
}

/** What the picker shows, or null while it is missing or busy switching. */
export function modePickerText(root: ParentNode, view: View): string | null {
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
    'main[aria-label="Main"] [data-view="session"] section[aria-labelledby] button:enabled:not([aria-disabled="true"])',
  );
  return [...buttons].find((button) => button.textContent === text) ?? null;
}

export function ranCount(root: ParentNode, command: string): number {
  const names = [
    ...conversationParts(root, "button[aria-label]").map((line) => line.getAttribute("aria-label")),
    ...conversationParts(root, ".sr-only").map((name) => name.textContent),
  ];
  return names.filter((name) => name?.startsWith(`Ran ${command}`)).length;
}

export function sessionRowCount(root: ParentNode): number {
  return root.querySelectorAll(
    'aside[aria-label="Sidebar"] ul[aria-label="Sessions"] li, aside[aria-label="Sidebar"] ul[aria-label="Needs you"] li',
  ).length;
}

export function smokeSessionRow(
  root: ParentNode,
  list: "Sessions" | "Archived" = "Sessions",
): HTMLButtonElement | null {
  const rows = root.querySelectorAll<HTMLButtonElement>(
    `aside[aria-label="Sidebar"] ul[aria-label="${list}"] button[aria-label]`,
  );
  return [...rows].find((row) => sessionRowLabel.test(row.getAttribute("aria-label")!)) ?? null;
}

function smokeLabelPart(root: ParentNode, part: number): string | null {
  const label = smokeSessionRow(root)?.getAttribute("aria-label");
  return label ? (sessionRowLabel.exec(label)?.[part] ?? null) : null;
}

export function smokeSessionState(root: ParentNode): string | null {
  return smokeLabelPart(root, 2);
}

export function smokeSessionTitle(root: ParentNode): string | null {
  return smokeLabelPart(root, 1);
}

export function smokeSessionPinned(root: ParentNode): boolean {
  return smokeSessionRow(root)?.querySelector("[data-pinned]") != null;
}

export function drawerButton(root: ParentNode, drawer: "Snoozed" | "Archived") {
  const buttons = root.querySelectorAll<HTMLButtonElement>('aside[aria-label="Sidebar"] button');
  return [...buttons].find((button) => button.firstElementChild?.textContent === drawer) ?? null;
}

export function drawerCount(root: ParentNode, drawer: "Snoozed" | "Archived"): string | null {
  const count = drawerButton(root, drawer)?.children[1];
  return count?.tagName === "SPAN" ? count.textContent : null;
}

export function menuItem(root: ParentNode, text: string): HTMLElement | null {
  const items = root.querySelectorAll<HTMLElement>('[role="menuitem"]');
  return [...items].find((item) => item.textContent === text) ?? null;
}

export function failureNotice(root: ParentNode): string | null {
  return root.querySelector('aside[aria-label="Sidebar"] [data-notice]')?.textContent ?? null;
}

export function titleField(root: ParentNode): HTMLInputElement | null {
  return root.querySelector<HTMLInputElement>(
    'aside[aria-label="Sidebar"] input[aria-label="Session title"]',
  );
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

const sessionViewSelector = 'main[aria-label="Main"] [data-view="session"]';

/** What the fake agent's `model` script says when the session runs "Fake large" at "High". */
export const modelReply = "Running the model fake-large at the thinking level high.";

/** The first row of the queue list above the composer whose text starts with the label. */
export function queueRow(root: ParentNode, label: "Steering:" | "Follow-up:"): HTMLElement | null {
  const rows = root.querySelectorAll<HTMLElement>(
    `${sessionViewSelector} ul[aria-label="Queued messages"] li`,
  );
  return [...rows].find((row) => row.textContent?.startsWith(label)) ?? null;
}

export function queueRowCount(root: ParentNode): number {
  return root.querySelectorAll(`${sessionViewSelector} ul[aria-label="Queued messages"] li`).length;
}

/** The line above the queue that says queued messages wait for a reply to finish. */
export function waitingLineShown(root: ParentNode): boolean {
  const lines = root.querySelectorAll<HTMLElement>(`${sessionViewSelector} p`);
  return [...lines].some((line) => line.textContent?.startsWith("Queued messages wait."));
}

/** The button of a queue row with this name, if the row has it. */
export function rowButton(row: ParentNode, name: string): HTMLButtonElement | null {
  return row.querySelector<HTMLButtonElement>(`button[aria-label="${name}"]`);
}

/** How many of the user's messages in the conversation are exactly this text. */
export function userMessageCount(root: ParentNode, text: string): number {
  return conversationParts(root, 'article[aria-label="You"]').filter(
    (message) => message.textContent === text,
  ).length;
}

export function agentReplyShown(root: ParentNode, text: string): boolean {
  return conversationParts(root, 'article[aria-label="Fake agent"]').some((message) =>
    message.textContent?.includes(text),
  );
}

/** The context meter, once the session's agent offers it. */
export function contextMeter(root: ParentNode): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(
    `${sessionViewSelector} button[aria-label^="Context: "]`,
  );
}

/** The meter's whole percentage, such as "42%", or null while it says the figure is not known. */
export function contextPercentShown(root: ParentNode): string | null {
  const name = contextMeter(root)?.getAttribute("aria-label");
  return name ? (/^Context: (\d+%) used$/.exec(name)?.[1] ?? null) : null;
}

/** The meter's open popover. */
export function contextPopover(root: ParentNode): HTMLElement | null {
  return root.querySelector<HTMLElement>('[role="dialog"][aria-label="Context"]');
}

export function popoverButton(popover: ParentNode, name: string): HTMLButtonElement | null {
  const buttons = popover.querySelectorAll<HTMLButtonElement>("button");
  return [...buttons].find((button) => button.textContent === name) ?? null;
}

/** Whether the popover says how much of the context is used, as a percentage. */
export function popoverPercentShown(popover: ParentNode): boolean {
  return [...popover.querySelectorAll("p")].some((line) =>
    /^\d+% of the context used$/.test(line.textContent ?? ""),
  );
}

/** Whether the conversation holds a compaction line with exactly these words. */
export function compactionShown(root: ParentNode, words: string): boolean {
  return conversationParts(root, "[data-words]").some((line) => line.textContent === words);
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

export async function checkNotifications(step: SmokeChannel["step"]) {
  step("Notifications");
  settingsPageButton(document, "Notifications")!.click();
  await until(() => {
    const page = dialogTitled(document, "Notifications");
    if (!page) return false;
    const selects = page.querySelectorAll('[role="combobox"][aria-labelledby]');
    const names = [...selects].map(
      (select) => document.getElementById(select.getAttribute("aria-labelledby")!)?.textContent,
    );
    return ["Approval", "Question", "Finished", "Failed"].every((name) => names.includes(name));
  }, "the Notifications page to show a choice for each kind");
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

export function transcriptionShown(root: ParentNode): boolean {
  const page = dialogTitled(root, "Dictation");
  return (
    !!page &&
    [...page.querySelectorAll("section h3")].some(
      (heading) => heading.textContent === "Transcription",
    )
  );
}

export async function checkDictation() {
  await until(
    () => settingsPageButton(document, "Dictation") !== null,
    "the settings window's Dictation page button",
  );
  settingsPageButton(document, "Dictation")!.click();
  await until(
    () => transcriptionShown(document) && dictationModels(document).length > 0,
    "the Dictation page to show Transcription and the server's models",
  );
}

async function checkWordList() {
  settingsPageButton(document, "Word list")!.click();
  const page = () => dialogTitled(document, "Word list");
  const term = "WhalesharkSmoke";
  const remove = () =>
    page()?.querySelector<HTMLButtonElement>('[aria-label="Delete ' + term + '"]');
  await until(() => !!page() && !!buttonWithText(page()!, "Add term"), "the personal word list");
  buttonWithText(page()!, "Add term")!.click();
  const input = () =>
    document.querySelector<HTMLInputElement>('input[aria-label="Term"]') ??
    fieldLabelled(document, "Term");
  await until(() => !!input(), "the term field");
  typeInto(input()!, term);
  await until(
    () =>
      !!dialogTitled(document, "Add term") &&
      buttonWithText(dialogTitled(document, "Add term")!, "Save")?.disabled === false,
    "an enabled Save button",
  );
  buttonWithText(dialogTitled(document, "Add term")!, "Save")!.click();
  await until(() => !!remove(), "the saved personal term");
  remove()!.click();
  await until(() => !!buttonWithText(document, "Delete"), "the deletion confirmation");
  buttonWithText(document, "Delete")!.click();
  await until(
    () => !!page() && !remove() && !!page()?.textContent?.includes("No terms yet"),
    "the empty personal word list",
  );
}

export function chosenMachine(root: ParentNode): string | null {
  const label = root
    .querySelector('aside[aria-label="Sidebar"] button[aria-label^="Machine: "]')
    ?.getAttribute("aria-label");
  return label ? label.slice("Machine: ".length) : null;
}

export function listedMachines(root: ParentNode): string[] {
  const items = root.querySelectorAll('[role="menu"] [role="menuitem"][aria-label^="Machine: "]');
  return [...items].map((item) => item.getAttribute("aria-label")!.slice("Machine: ".length));
}

export function machineItem(root: ParentNode, name: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(
    `[role="menu"] [role="menuitem"][aria-label^="Machine: ${name}, "]`,
  );
}

export function buttonWithText(root: ParentNode, text: string): HTMLButtonElement | null {
  const buttons = root.querySelectorAll<HTMLButtonElement>("button");
  return [...buttons].find((button) => button.textContent === text) ?? null;
}

export function fieldLabelled(root: ParentNode, label: string): HTMLInputElement | null {
  const fields = root.querySelectorAll<HTMLInputElement>("input");
  return (
    [...fields].find((field) =>
      [...(field.labels ?? [])].some((element) => element.textContent === label),
    ) ?? null
  );
}

const smokeMachineName = "Smoke machine";

async function checkCleanup() {
  settingsPageButton(document, "General")!.click();
  const open = () => {
    const page = dialogTitled(document, "General");
    return page && buttonWithText(page, "Clean up worktrees…");
  };
  await until(() => open()?.disabled === false, "the worktree cleanup button in General");
  open()!.click();
  const dialog = () => dialogTitled(document, "Clean up worktrees");
  await until(
    () => !!dialog()?.textContent?.includes("No worktree is ready to clean up."),
    "an empty worktree cleanup plan",
  );
  buttonWithText(dialog()!, "Close")!.click();
  await until(() => !dialog(), "the worktree cleanup dialog to close");
}

async function checkMachines(packaged: boolean) {
  function copies(...names: string[]) {
    const rows = [
      ...document.querySelectorAll<HTMLButtonElement>(
        'aside[aria-label="Sidebar"] button[data-row-id]',
      ),
    ].filter((row) => sessionRowLabel.test(row.getAttribute("aria-label") ?? ""));
    if (packaged) return sessionRowCount(document) === 0;
    return (
      rows.length === names.length &&
      new Set(rows.map((row) => row.dataset.rowId)).size === names.length &&
      names.every((name) =>
        rows.some((row) =>
          document
            .getElementById(row.getAttribute("aria-describedby") ?? "")
            ?.textContent?.includes("On " + name + ", Connected"),
        ),
      )
    );
  }
  const directoryShown = () =>
    connectedToMachine(document) &&
    (packaged ? sessionRowCount(document) === 0 : onlySmokeSessionShown(document));
  settingsPageButton(document, "Connections")!.click();
  const addButton = () => {
    const page = dialogTitled(document, "Connections");
    return page && buttonWithText(page, "Add a connection…");
  };
  await until(() => addButton() !== null, "the Connections page's Add a connection button");
  addButton()!.click();
  const dialog = () => dialogTitled(document, "Add a connection");
  await until(() => dialog() !== null, "the connection dialog");
  for (const [label, text] of [
    ["Name", smokeMachineName],
    ["Host", "127.0.0.1"],
  ] as const) {
    const field = fieldLabelled(dialog()!, label);
    if (!field) throw new Error(`The connection dialog has no ${label} field`);
    typeInto(field, text);
  }
  await until(
    () => buttonWithText(dialog()!, "Save")?.disabled === false,
    "the Save button to take the typed connection",
  );
  buttonWithText(dialog()!, "Save")!.click();
  await until(() => dialog() === null, "the connection dialog to close");
  await until(
    () => chosenMachine(document) === `${smokeMachineName}, Connected`,
    () => `the picker to show ${smokeMachineName} connected, not "${chosenMachine(document)}"`,
    turnTimeoutMs,
  );
  await until(
    () => directoryShown() && copies(smokeMachineName),
    "the directory of the machine reached over SSH",
  );
  dialogTitled(document, "Connections")!
    .querySelector<HTMLButtonElement>('button[aria-label="Close"]')!
    .click();
  await until(() => dialogTitled(document, "Connections") === null, "the settings window to close");
  addProjectButton(document)!.click();
  const add = () => dialogTitled(document, "Add project");
  await until(() => {
    const listing = add()?.querySelector('[role="listbox"]');
    return (
      !!listing?.getAttribute("aria-label")?.endsWith(" on " + smokeMachineName) &&
      !!listing.querySelector('[role="option"][aria-label^="' + smokeProjectName + '"]')
    );
  }, "the home folder on the stand-in SSH machine");
  buttonWithText(add()!, "Cancel")!.click();
  await until(() => add() === null, "the remote folder browser to close");
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "M", ctrlKey: true, shiftKey: true, bubbles: true }),
  );
  const both = ["This computer, Connected", `${smokeMachineName}, Connected`];
  await until(
    () => listedMachines(document).join() === both.join(),
    () => `the picker to list both machines, not "${listedMachines(document).join()}"`,
  );
  menuItem(document, "All machines")!.click();
  await until(
    () =>
      copies("This computer", smokeMachineName) &&
      !!document.querySelector('[aria-label="Machines: all, 2 connected of 2"]'),
    "both copies under All machines",
  );
  await until(() => !machineItem(document, "This computer"), "the picker to close");
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "M", ctrlKey: true, shiftKey: true, bubbles: true }),
  );
  await until(() => !!machineItem(document, "This computer"), "the local filter");
  machineItem(document, "This computer")!.click();
  await until(
    () => chosenMachine(document) === both[0] && directoryShown() && copies("This computer"),
    () => `this computer's directory again, not that of "${chosenMachine(document)}"`,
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

/** Presses Enter in a field, with Alt held when `alt` is true. */
function pressEnter(field: HTMLInputElement | HTMLTextAreaElement, alt: boolean) {
  field.focus();
  field.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", altKey: alt, bubbles: true, cancelable: true }),
  );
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
  const field = fieldLabelled(dialog, "Folder");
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

async function chooseMode(view: View, label: string) {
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

/** Chooses an option of a picker of a view once the picker has listed its options. */
async function choosePicker(view: View, picker: string, label: string) {
  await until(
    () => viewPickerText(document, view, picker) !== null,
    `the ${view} view's ${picker} picker to be ready`,
  );
  await choose(viewPicker(document, view, picker)!, label);
  await until(
    () => viewPickerText(document, view, picker)?.includes(label) === true,
    () => `the ${picker} picker to show ${label}, not "${viewPickerText(document, view, picker)}"`,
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

/** Waits for the smoke session to be done, after a reply that leaves it so. */
async function untilDone(what: string) {
  await until(() => smokeSessionState(document) === "Done", what, turnTimeoutMs);
}

/** Starts the session with the model "Fake large" at the level "High", and checks the reply. */
async function checkModelStart() {
  await choosePicker("new-session", "Model", "Fake large");
  await choosePicker("new-session", "Thinking", "High");
  await sendFromComposer("model");
  await answerInPanel("Trust this folder?", "Trust");
  await until(() => onlySmokeSessionShown(document), "the sidebar to show only the smoke session");
  await untilDone("the model reply to end");
  await until(
    () => agentReplyShown(document, modelReply),
    `the reply to name the model and the level: ${modelReply}`,
    turnTimeoutMs,
  );
}

/** Steers `steps` with "left", and checks the row, the message, the reply and the row going. */
function seenOnAnyChange(condition: () => boolean, what: string, timeoutMs: number) {
  return new Promise<void>((resolve, reject) => {
    const check = () => {
      try {
        if (condition()) finish();
      } catch (error) {
        observer.disconnect();
        clearTimeout(timer);
        reject(error);
      }
    };
    const observer = new MutationObserver(check);
    const timer = setTimeout(() => {
      observer.disconnect();
      reject(new Error(`Timed out: ${what}`));
    }, timeoutMs);
    const finish = () => {
      observer.disconnect();
      clearTimeout(timer);
      resolve();
    };
    observer.observe(document.body, {
      childList: true,
      subtree: true,
      characterData: true,
      attributes: true,
    });
    check();
  });
}

async function pickSuggestion(
  field: HTMLTextAreaElement,
  typed: string,
  option: string,
  expected: string,
) {
  const offered = seenOnAnyChange(
    () => optionNamed(document, option) !== null,
    `the option ${option}`,
    turnTimeoutMs,
  );
  typeInto(field, typed);
  await offered;
  const picked = seenOnAnyChange(
    () => field.value === expected && !field.hasAttribute("aria-controls"),
    `the field to hold "${expected}"`,
    turnTimeoutMs,
  );
  optionNamed(document, option)!.click();
  await picked;
}

async function sha256(file: Blob) {
  const bytes = await file.arrayBuffer();
  const hash = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(hash), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

export function sentAttachments(root: ParentNode, hashes: readonly string[]) {
  const message = conversationParts(root, 'article[aria-label="You"]').findLast((entry) =>
    entry.textContent?.startsWith("attachments"),
  );
  return (
    !!message &&
    !!message.querySelector('[role="group"][aria-label^="dot.png, "]') &&
    !!message.querySelector('[role="group"][aria-label^="hello.txt, "]') &&
    conversationParts(root, 'article[aria-label="Fake agent"] [data-body]').some(
      (body) => follows(body, message) && hashes.every((hash) => body.textContent?.includes(hash)),
    )
  );
}

async function checkComposerInputs() {
  const field = messageField(document)!;
  await pickSuggestion(field, "/ec", "/echo", "/echo ");
  const echoed = seenOnAnyChange(
    () =>
      userMessageCount(document, "/echo hi") === 1 &&
      conversationParts(document, 'article[aria-label="Fake agent"] [data-body]').some(
        (body) => body.textContent === "hi",
      ) &&
      smokeSessionState(document) === "Done",
    "the echo reply hi",
    turnTimeoutMs,
  );
  typeInto(field, field.value + "hi");
  pressEnter(field, false);
  await echoed;
  await pickSuggestion(field, "@not", "notes.txt", "@notes.txt ");
  typeInto(field, "attachments");
  const png = Uint8Array.from(
    atob(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
    ),
    (c) => c.charCodeAt(0),
  );
  const files = [
    new File([png], "dot.png", { type: "image/png" }),
    new File(["Hello"], "hello.txt", { type: "text/plain" }),
  ];
  const hashes = await Promise.all(files.map(sha256));
  const dataTransfer = new DataTransfer();
  for (const file of files) dataTransfer.items.add(file);
  const ready = seenOnAnyChange(
    () =>
      files.every((file) =>
        document.querySelector(
          `[role="group"][aria-label^="${file.name}, "][aria-label$=", ready"] button[aria-label="Remove ${file.name}"]`,
        ),
      ),
    "both uploads to be ready",
    turnTimeoutMs,
  );
  field.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer }));
  await ready;
  const received = seenOnAnyChange(
    () => sentAttachments(document, hashes) && smokeSessionState(document) === "Done",
    "both attachment chips and their hashes in the reply",
    turnTimeoutMs,
  );
  pressEnter(field, false);
  await received;
}

export function buildNoticeShown(root: ParentNode) {
  return conversationParts(root, '[role="note"][aria-label="Session notice"]').some(
    (note) =>
      note.textContent === "The build passed." &&
      note.querySelector("strong")?.textContent === "build",
  );
}

export function secretProvided(root: ParentNode, hash: string) {
  const line = conversationParts(root, 'article[aria-label="Secret requested"] [data-end]').at(-1);
  const reply = conversationParts(root, 'article[aria-label="Fake agent"] [data-body]').at(-1);
  return (
    line?.textContent === "Provided" &&
    !!reply &&
    follows(reply, line) &&
    reply.textContent?.includes(hash) === true
  );
}

async function checkSecretAnswer(action: "Provide" | "Decline") {
  await sendFromComposer("tools-secret");
  const field = () =>
    document.querySelector<HTMLInputElement>(
      'section[aria-labelledby] input[type="password"][aria-label="Package registry token"]',
    );
  await until(
    () => panelTitle(document) === "Secret requested" && field() !== null,
    `the secret request to ${action}`,
    turnTimeoutMs,
  );
  const value = crypto.randomUUID();
  const hash = await sha256(new Blob([value]));
  const input = field()!;
  input.focus();
  document.execCommand("insertText", false, value);
  document.execCommand("undo");
  if (input.value) throw new Error("Could not undo typing in the secret field");
  document.execCommand("redo");
  if (input.value !== value) throw new Error("Could not redo typing in the secret field");
  await until(() => panelButton(document, action) !== null, action);
  panelButton(document, action)!.click();
  await Promise.resolve();
  const pending = field();
  if (!pending?.disabled) throw new Error("Expected a pending secret answer");
  // Chromium only runs editing commands on an enabled field. Try them before the reply arrives.
  pending.disabled = false;
  pending.focus();
  document.execCommand("undo");
  const empty = !pending.value;
  document.execCommand("redo");
  pending.disabled = true;
  if (!empty || pending.value) throw new Error(`Expected a fresh secret field after ${action}`);
  await until(() => panelTitle(document) === null, "the secret panel to go", turnTimeoutMs);
  if (action === "Provide") {
    await until(
      () => smokeSessionState(document) === "Done" && secretProvided(document, hash),
      "Provided and the hash in the last reply",
      turnTimeoutMs,
    );
  } else await untilDone("the declined secret request to finish");
}

async function checkAgentTools() {
  await sendFromComposer("tools-message");
  await until(
    () => buildNoticeShown(document) && smokeSessionState(document) === "Done",
    "the build notice with build in bold",
    turnTimeoutMs,
  );

  await checkSecretAnswer("Provide");

  await sendFromComposer("tools-hold");
  const marked = () =>
    smokeSessionRow(document)?.textContent?.includes(
      "In the background: pnpm build in the background",
    );
  await until(
    () =>
      smokeSessionState(document) === "Working" &&
      marked() === true &&
      agentReplyShown(document, "keep_working gave"),
    "the background mark and the hold reply",
    turnTimeoutMs,
  );
  const composer = messageField(document)!;
  typeInto(composer, "tools-release");
  pressEnter(composer, true);
  await until(
    () =>
      smokeSessionState(document) === "Done" &&
      marked() === false &&
      userMessageCount(document, "tools-release") === 1,
    "the background mark to go",
    turnTimeoutMs,
  );
}

async function checkSteering() {
  await sendFromComposer("steps");
  await seenOnAnyChange(
    () => ranCount(document, "pnpm run step-1") === 1,
    "the first step to run",
    turnTimeoutMs,
  );
  const steeringRow = seenOnAnyChange(
    () => queueRow(document, "Steering:") !== null,
    'a "Steering:" row',
    turnTimeoutMs,
  );
  typeInto(messageField(document)!, "left");
  pressEnter(messageField(document)!, false);
  await steeringRow;
  await until(
    () =>
      userMessageCount(document, "left") === 1 &&
      agentReplyShown(document, "Steered: left") &&
      queueRowCount(document) === 0,
    'the message "left", the reply "Steered: left" and the row going',
    turnTimeoutMs,
  );
  await untilDone("the steps to end");
}

/** Queues `default` behind `slow`, stops, and sends the queued message now. */
async function checkQueue() {
  const defaults = userMessageCount(document, "default");
  await sendFromComposer("slow");
  await until(() => replyStreaming(document), "the slow reply to start streaming", turnTimeoutMs);
  typeInto(messageField(document)!, "default");
  pressEnter(messageField(document)!, true);
  await until(() => queueRow(document, "Follow-up:") !== null, 'a "Follow-up:" row', turnTimeoutMs);
  await until(() => stopButton(document) !== null, "the Stop button");
  stopButton(document)!.click();
  await until(() => stoppedShown(document), 'the conversation to show "Stopped"');
  await until(() => smokeSessionState(document) === "Stopped", "the smoke session to be stopped");
  await until(() => waitingLineShown(document), "the line that says queued messages wait");
  await until(() => {
    const row = queueRow(document, "Follow-up:");
    return row !== null && rowButton(row, "Send now") !== null;
  }, 'the "Send now" button of the follow-up row');
  rowButton(queueRow(document, "Follow-up:")!, "Send now")!.click();
  await until(
    () => userMessageCount(document, "default") === defaults + 1 && queueRowCount(document) === 0,
    "the queued `default` to run",
    turnTimeoutMs,
  );
  await untilDone("the queued `default` turn to end");
}

/** Opens the context meter, checks its percentage, and compacts. */
async function checkCompaction() {
  await until(
    () => contextPercentShown(document) !== null,
    () => `the context meter to show a percentage, not "${contextMeter(document)?.ariaLabel}"`,
    turnTimeoutMs,
  );
  contextMeter(document)!.click();
  await until(() => {
    const popover = contextPopover(document);
    return popover !== null && popoverPercentShown(popover);
  }, "the meter's popover to show a percentage");
  await until(() => {
    const compact = popoverButton(contextPopover(document)!, "Compact");
    return compact !== null && !compact.disabled;
  }, "the Compact button to be enabled");
  popoverButton(contextPopover(document)!, "Compact")!.click();
  await until(
    () => compactionShown(document, "Compacted the conversation"),
    'the conversation to show "Compacted the conversation"',
    turnTimeoutMs,
  );
  await untilDone("the compaction to end");
}

function pressKey(element: HTMLElement, key: string, shiftKey = false) {
  element.focus();
  element.dispatchEvent(
    new KeyboardEvent("keydown", { key, shiftKey, bubbles: true, cancelable: true }),
  );
}

function focusEnters(selector: string, what: string) {
  return new Promise<void>((resolve, reject) => {
    const entered = () => document.activeElement?.closest(selector) != null;
    const onFocus = () => {
      if (!entered()) return;
      document.removeEventListener("focusin", onFocus);
      clearTimeout(timer);
      resolve();
    };
    const timer = setTimeout(() => {
      document.removeEventListener("focusin", onFocus);
      reject(new Error(`Timed out: ${what}`));
    }, 10_000);
    document.addEventListener("focusin", onFocus);
  });
}

async function chooseFromRowMenu(row: HTMLElement, text: string) {
  const listed = seenOnAnyChange(
    () => menuItem(document, text) !== null,
    `the row menu to offer ${text}`,
    10_000,
  );
  const focused = focusEnters('[role="menu"]', "focus in the row menu");
  pressKey(row, "F10", true);
  await listed;
  await focused;
  const items = document.querySelectorAll('[role="menuitem"]').length;
  for (
    let step = 0;
    step <= items && !menuItem(document, text)!.hasAttribute("data-highlighted");
    step++
  ) {
    const highlighted = seenOnAnyChange(
      () => document.querySelector('[role="menuitem"][data-highlighted]') !== null,
      "a highlighted menu item",
      10_000,
    );
    document.activeElement!.dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowDown", bubbles: true, cancelable: true }),
    );
    await highlighted;
  }
  if (!menuItem(document, text)!.hasAttribute("data-highlighted")) {
    throw new Error(`The row menu's ${text} could not be highlighted`);
  }
  document.activeElement!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
  );
}

function rowActionSeen(condition: () => boolean, what: string) {
  return seenOnAnyChange(
    () => {
      const failure = failureNotice(document);
      if (failure !== null) throw new Error(`Waiting for ${what}, the sidebar said: ${failure}`);
      return condition();
    },
    what,
    10_000,
  );
}

async function checkSessionList() {
  const editing = seenOnAnyChange(() => titleField(document) !== null, "the title field", 10_000);
  pressKey(smokeSessionRow(document)!, "F2");
  await editing;
  const renamed = rowActionSeen(
    () => smokeSessionTitle(document) === smokeTitle,
    `the row's title to become ${smokeTitle}`,
  );
  typeInto(titleField(document)!, smokeTitle);
  pressEnter(titleField(document)!, false);
  await renamed;

  const pinned = rowActionSeen(() => smokeSessionPinned(document), "the pin icon");
  await chooseFromRowMenu(smokeSessionRow(document)!, "Pin");
  await pinned;

  const archived = rowActionSeen(
    () => smokeSessionRow(document) === null && drawerCount(document, "Archived") === "1",
    "the session to leave Sessions and the Archived drawer to count 1",
  );
  await chooseFromRowMenu(smokeSessionRow(document)!, "Archive");
  await archived;
  const inDrawer = seenOnAnyChange(
    () => smokeSessionRow(document, "Archived") !== null,
    "the session in the Archived drawer",
    10_000,
  );
  drawerButton(document, "Archived")!.click();
  await inDrawer;

  const back = rowActionSeen(
    () => smokeSessionRow(document) !== null,
    "the session back in Sessions",
  );
  await chooseFromRowMenu(smokeSessionRow(document, "Archived")!, "Unarchive");
  await back;
}

function worktreeChoice() {
  return document.querySelector<HTMLElement>(
    '[data-view="new-session"] [role="checkbox"][aria-label="Worktree"]',
  );
}

export function completedWorktreeRow(root: ParentNode) {
  const rows = root.querySelectorAll<HTMLElement>(
    'aside[aria-label="Sidebar"] button[data-row-id][aria-current="page"]',
  );
  return [...rows].find(
    (row) => sessionRowLabel.exec(row.getAttribute("aria-label") ?? "")?.[2] === "Done",
  );
}

async function checkWorktree() {
  newSessionButton(document)!.click();
  await until(() => pickerText(document, "Project") !== null, "the project picker");
  if (!pickerText(document, "Project")?.includes(smokeSessionName))
    await choosePicker("new-session", "Project", smokeSessionName);
  await until(
    () => pickerText(document, "Agent")?.includes(smokeAgentName) === true,
    "the fake agent",
  );
  await until(
    () => worktreeChoice()?.hasAttribute("data-disabled") === false,
    "the Worktree choice (Git 2.34.0 or newer is required)",
  );
  worktreeChoice()!.click();
  await until(
    () => viewPickerText(document, "new-session", "Base")?.includes("Current") === true,
    "Current as the base",
  );
  await sendFromComposer("default");
  await until(
    () =>
      sessionRowCount(document) === 2 &&
      !!document.querySelector('main button[aria-label="Branch ws/default"]') &&
      !!completedWorktreeRow(document),
    "a second session on ws/default with its turn done",
    turnTimeoutMs,
  );
  await chooseFromRowMenu(completedWorktreeRow(document)!, "Remove worktree…");
  const confirm = () => {
    const dialog = dialogTitled(document, "Remove worktree");
    return dialog?.textContent?.includes("No changes reported")
      ? buttonWithText(dialog, "Remove worktree")
      : null;
  };
  await until(() => confirm()?.disabled === false, "the clean worktree check");
  confirm()!.click();
  await until(
    () =>
      document
        .querySelector(sessionViewSelector)
        ?.textContent?.includes(
          "This session's worktree was removed. Start a new session to keep working.",
        ) === true,
    "the removed worktree notice",
    turnTimeoutMs,
  );
}

async function checkTerminal() {
  const pane = document.querySelector<HTMLElement>('[aria-label="Bottom pane"][data-region]')!;
  const drawn = (text: string) =>
    [...pane.querySelectorAll(".xterm-rows > div")].some((row) =>
      row.textContent?.replaceAll("\u00a0", " ").includes(text),
    );
  document.querySelector<HTMLButtonElement>('button[aria-label="Bottom pane"]')!.click();
  await until(() => drawn("ws$ "), "the terminal prompt");
  const input = pane.querySelector<HTMLTextAreaElement>("[data-terminal-input]")!;
  input.focus();
  input.dispatchEvent(
    new InputEvent("input", { data: "smoke", inputType: "insertText", bubbles: true }),
  );
  input.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "Enter",
      code: "Enter",
      keyCode: 13,
      bubbles: true,
      cancelable: true,
    }),
  );
  await until(() => drawn("got smoke"), "the terminal reply");
  pane.querySelector<HTMLButtonElement>('button[aria-label="Close Terminal 1"]')!.click();
  await until(
    () =>
      !!document.querySelector('[role="dialog"]') &&
      !!buttonWithText(document.querySelector('[role="dialog"]')!, "Close"),
    "the terminal close confirmation",
  );
  buttonWithText(document.querySelector('[role="dialog"]')!, "Close")!.click();
  await until(() => !!pane.textContent?.includes("No terminals"), "the terminal to close");
  pane.querySelector<HTMLButtonElement>('button[aria-label="Close bottom pane"]')!.click();
}

export async function checkSession(step: SmokeChannel["step"]) {
  step("New session");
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
  await until(
    () => worktreeChoice()?.getAttribute("aria-checked") === "false",
    "Worktree initially unchecked",
  );
  step("Model");
  await checkModelStart();
  step("Composer");
  await checkComposerInputs();
  step("Steering");
  await checkSteering();
  step("Default turn");
  await sendFromComposer("default");
  await until(
    () => defaultTurnMissing(document) === null && smokeSessionState(document) === "Done",
    () => `the conversation to show ${defaultTurnMissing(document) ?? "the session done"}`,
    turnTimeoutMs,
  );
  // The fake waits for tool discovery once per process. Archiving closes this agent.
  step("Decline secret");
  await checkSecretAnswer("Decline");
  step("Session list");
  await checkSessionList();
  step("Allow once");
  await sendFromComposer("approval");
  await answerInPanel("Run a command", "Allow once");
  await until(
    () => ranCount(document, approvalCommand) === 1 && smokeSessionState(document) === "Done",
    "the approved command to run and the smoke session to be done",
    turnTimeoutMs,
  );
  step("Full access");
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
  step("Queue");
  await checkQueue();
  step("Compaction");
  await checkCompaction();
  step("Agent tools");
  await checkAgentTools();
  step("Terminal");
  await checkTerminal();
}

function clientRendered(root: ParentNode) {
  const main = root.querySelector('main[aria-label="Main"]');
  return (
    !!main &&
    main.querySelector("h1")?.textContent === "Connect to a machine" &&
    main.textContent.includes(
      "Whaleshark on Windows works with servers on your other machines over SSH.",
    ) &&
    !!fieldLabelled(main, "Name") &&
    !!fieldLabelled(main, "Host") &&
    buttonWithText(main, "Save")?.disabled === true &&
    !!buttonWithText(main, "Cancel")
  );
}

async function checkWindows(version: string) {
  if (sampleRowShown(document) || document.body.textContent.includes("This computer"))
    throw Error("Unexpected local or sample machine");
  document
    .querySelector<HTMLButtonElement>('aside[aria-label="Sidebar"] button[aria-label="Settings"]')!
    .click();
  await until(() => {
    const text = dialogTitled(document, "General")?.textContent;
    return !!text?.includes("App version") && text.includes(version);
  }, "General to show the app version");
  settingsPageButton(document, "Connections")!.click();
  await until(() => {
    const page = dialogTitled(document, "Connections");
    return !!page && !!buttonWithText(page, "Add a connection…");
  }, "the empty Connections page");
  const page = dialogTitled(document, "Connections")!;
  if (page.querySelector('[role="group"]') || /Pair Android|This computer/.test(page.textContent))
    throw Error("Unexpected local connection controls");
}

function instanceBadge() {
  const badge = document.querySelector('aside[aria-label="Sidebar"] [aria-label^="Instance "]');
  return badge?.getAttribute("aria-label") === "Instance " + badge?.textContent
    ? badge?.textContent
    : null;
}

export async function checkShell(channel: SmokeChannel, packaged = false, clientVersion?: string) {
  // The window controls show only when the web app accepts the preload's desktop interface.
  await until(
    () => shellRendered(document, clientVersion !== undefined),
    "the shell and its window controls to render",
    clientVersion === undefined ? 10000 : 90000,
  );
  const policy = document.querySelector<HTMLMetaElement>(
    'meta[http-equiv="Content-Security-Policy"]',
  )?.content;
  const directives = policy?.split(";").map((rule) => rule.trim()) ?? [];
  if (
    !directives.includes("script-src 'self'") ||
    !directives.includes("style-src 'self' 'unsafe-inline'") ||
    directives.filter((rule) => rule.includes("'unsafe-inline'")).length !== 1
  )
    throw Error("Unexpected built script or style policy");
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
  if (clientVersion !== undefined) {
    channel.step("Windows connections");
    await checkWindows(clientVersion);
    await checkNotifications(channel.step);
    return instanceBadge();
  }
  await until(
    () => connectedToMachine(document),
    `the Connections button to say "Connected to" a machine, not "${connectionText(document)}"`,
  );
  if (sampleRowShown(document)) throw new Error("A row from the sample set is shown");
  await until(() => {
    const capture = document.documentElement.dataset.microphone;
    if (capture === "failed")
      throw new Error("The fake microphone did not produce 3,200-sample chunks");
    return capture === "passed";
  }, "two 3,200-sample chunks from the fake microphone");
  if (!packaged) await checkSession(channel.step);
  channel.step("Add project");
  await checkAddProject(channel);
  channel.step("Dictation");
  await checkDictation();
  if (!packaged) {
    channel.step("Word list");
    await checkWordList();
  }
  await checkNotifications(channel.step);
  if (!packaged) {
    channel.step("Worktree cleanup");
    await checkCleanup();
  }
  channel.step("Machines");
  await checkMachines(packaged);
  if (!packaged) {
    channel.step("Worktree");
    await checkWorktree();
    channel.step("Subagents");
    newSessionButton(document)!.click();
    await until(
      () =>
        pickerText(document, "Project")?.includes(smokeSessionName) === true &&
        pickerText(document, "Agent")?.includes(smokeAgentName) === true,
      "the fake parent project and agent",
    );
    await chooseMode("new-session", "Full access");
    if (worktreeChoice()?.getAttribute("aria-checked") === "true") worktreeChoice()!.click();
    await until(
      () => worktreeChoice()?.getAttribute("aria-checked") === "false",
      "the parent in the project folder",
    );
    await sendFromComposer("tools-subagent");
    await until(
      () => userMessageCount(document, "tools-subagent") === 1,
      "the fake parent’s start message",
      turnTimeoutMs,
    );
    const disclosure = () =>
      document.querySelector<HTMLButtonElement>('aside button[aria-label^="Show subagents of "]');
    await until(
      () => !!disclosure(),
      () =>
        `the fake parent disclosure (rows ${sessionRowCount(document)}, request ${panelTitle(document) ?? "none"}, state ${document.querySelector('aside button[data-row-id][aria-current="page"]')?.getAttribute("aria-label")?.slice(0, 160)})`,
      turnTimeoutMs,
    );
    disclosure()!.click();
    const child = () =>
      document.querySelector<HTMLButtonElement>(
        'aside button[data-row-id][aria-label^="Check the folder,"]',
      );
    await until(() => !!child(), "the nested fake child", turnTimeoutMs);
    child()!.click();
    await until(
      () =>
        !!child()?.hasAttribute("aria-current") &&
        !!document.querySelector(sessionViewSelector)?.textContent?.includes("Subagent of"),
      "the child conversation",
      turnTimeoutMs,
    );
  }
  return instanceBadge();
}
