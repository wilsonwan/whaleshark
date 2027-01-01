import {
  closedPageColours,
  hostilePage,
  pressed,
  pressHeight,
  smokePageFile,
  withPage,
} from "./closed-page-smoke.ts";

export interface ClosedPageVisits {
  address: string;
  connections: number;
  requests: string[];
  windows: number;
}

interface SmokeChannel {
  step: (name: string) => void;
  waitFor(what: string): void;
  setColorScheme(scheme: "light" | "dark"): Promise<void>;
  /** Moves the pointer to a point of the window. */
  hover(x: number, y: number): Promise<void>;
  press(x: number, y: number): Promise<void>;
  /** What came to a server on this computer that a closed page tries to reach. */
  visits(): Promise<ClosedPageVisits>;
  /** Writes the HTML file that is open in Files. */
  writePage(text: string): Promise<void>;
  /**
    The colours the window shows in an area, as `rgb(r, g, b)` with the most common first. One alone
    means that nothing can be seen there.
  */
  coloursIn(area: { x: number; y: number; width: number; height: number }): Promise<string[]>;
  projectFolder(): Promise<string>;
  /** The name the server gave for the machine the app runs on. */
  machineName(): Promise<string>;
}

const smokeProjectName = "smoke-project";

const smokeSessionName = "smoke-session";

const smokeAgentName = "Fake agent";

const smokeTitle = "smoke renamed";

const approvalCommand = "pnpm install";

const sessionStates = ["Idle", "Working", "Done", "Stopped", "Error"] as const;
const sessionRowLabel = new RegExp(
  `^(.+), ${smokeSessionName}, ${smokeAgentName}, (${sessionStates.join("|")})(?:, working in the background: pnpm build in the background)?(, unread)?(, pinned)?$`,
);

const expectedWindow = {
  light: "rgb(235, 238, 244)",
  dark: "rgb(9, 11, 15)",
} as const;

const bundledFonts = ["Geist Variable", "Geist Mono Variable"] as const;

export const sampleRowTitle = "Release checklist v0.0.1";

let sayWait = (_what: string) => {};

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
    sayWait(typeof what === "string" ? what : what());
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

function shellRendered(root: ParentNode, client = false) {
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
function connectionText(root: ParentNode): string | null {
  const label = root
    .querySelector('aside[aria-label="Sidebar"] button[aria-label^="Connections: "]')
    ?.getAttribute("aria-label");
  return label ? label.slice("Connections: ".length) : null;
}

function connectedToMachine(root: ParentNode): boolean {
  return /^Connected to \S/.test(connectionText(root) ?? "");
}

function newSessionButton(root: ParentNode): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(
    'aside[aria-label="Sidebar"] button[aria-label="New session"]',
  );
}

type View = "new-session" | "session";

function viewPicker(root: ParentNode, view: View, label: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(
    `main[aria-label="Main"] [data-view="${view}"] [role="combobox"][aria-label="${label}"]`,
  );
}

/** What a picker shows, or null while it is missing, busy or disabled. */
function viewPickerText(root: ParentNode, view: View, label: string): string | null {
  const picker = viewPicker(root, view, label);
  const ready =
    picker !== null &&
    picker.getAttribute("aria-busy") !== "true" &&
    !picker.hasAttribute("data-disabled");
  return ready ? (picker.textContent ?? "") : null;
}

const agentPickerLabel = "Agent and model";

/** The button that opens the agents, the effort or the permissions. */
function choicePicker(root: ParentNode, view: View, name: string): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(
    `main[aria-label="Main"] [data-view="${view}"] button[aria-label^="${name}, "]:enabled`,
  );
}

/** What the button says was chosen, or null while it is missing or disabled. */
function choicePickerText(root: ParentNode, view: View, name: string): string | null {
  const label = choicePicker(root, view, name)?.getAttribute("aria-label");
  return label ? label.slice(name.length + 2) : null;
}

const agentPickerText = (root: ParentNode, view: View) =>
  choicePickerText(root, view, agentPickerLabel);

export function popup(root: ParentNode, label: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[role="dialog"][aria-label="${label}"][data-open]`);
}

/** The option of the open list whose name starts with the label, if any. */
function optionNamed(root: ParentNode, label: string): HTMLElement | null {
  const options = root.querySelectorAll<HTMLElement>('[role="listbox"] [role="option"]');
  // A suggestion says its kind before its name, so its name is read where it stands alone.
  return (
    [...options].find((option) =>
      (option.querySelector('[data-testid="offer-name"]') ?? option).textContent?.startsWith(label),
    ) ?? null
  );
}

const sessionViewSelector = 'main[aria-label="Main"] [data-view="session"]';
const requestCard = `${sessionViewSelector} [data-request-card]`;

export function requestTitle(root: ParentNode): string | null {
  const card = root.querySelector(requestCard);
  if (!card) return null;
  const heading = card.querySelector(`[id="${card.getAttribute("aria-labelledby")}"]`);
  return heading?.textContent ?? null;
}

/** The button of the request card with exactly this text, once its request is loaded. */
function requestButton(root: ParentNode, text: string): HTMLButtonElement | null {
  const buttons = root.querySelectorAll<HTMLButtonElement>(
    `${requestCard} button:enabled:not([aria-disabled="true"])`,
  );
  return [...buttons].find((button) => button.textContent === text) ?? null;
}

/** Opens the work that shows as one line, so its steps can be read. */
function openSteps(root: ParentNode) {
  for (const line of conversationParts(root, '[data-work][aria-expanded="false"]')) line.click();
}

function ranCount(root: ParentNode, command: string): number {
  const names = [
    ...conversationParts(root, "button[aria-label]").map((line) => line.getAttribute("aria-label")),
    ...conversationParts(root, ".sr-only").map((name) => name.textContent),
  ];
  return names.filter((name) => name?.startsWith(`Ran ${command}`)).length;
}

export function sessionRowCount(root: ParentNode): number {
  return root.querySelectorAll(
    'aside[aria-label="Sidebar"] ul[aria-label="Sessions"] [data-row-id]',
  ).length;
}

function smokeSessionRow(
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

function smokeSessionTitle(root: ParentNode): string | null {
  return smokeLabelPart(root, 1);
}

function smokeSessionPinned(root: ParentNode): boolean {
  return smokeLabelPart(root, 4) !== null;
}

function drawerButton(root: ParentNode, drawer: "Snoozed" | "Archived") {
  const buttons = root.querySelectorAll<HTMLButtonElement>('aside[aria-label="Sidebar"] button');
  return [...buttons].find((button) => button.firstElementChild?.textContent === drawer) ?? null;
}

function drawerCount(root: ParentNode, drawer: "Snoozed" | "Archived"): string | null {
  const count = drawerButton(root, drawer)?.children[1];
  return count?.tagName === "SPAN" ? count.textContent : null;
}

function menuItem(root: ParentNode, text: string): HTMLElement | null {
  const items = root.querySelectorAll<HTMLElement>('[role="menuitem"]');
  return [...items].find((item) => item.textContent === text) ?? null;
}

function failureNotice(root: ParentNode): string | null {
  return root.querySelector('aside[aria-label="Sidebar"] [data-notice]')?.textContent ?? null;
}

function titleField(root: ParentNode): HTMLInputElement | null {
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
  if (conversationParts(root, 'button[aria-label="Reasoning summary"]').length === 0)
    return "a reasoning summary line";
  if (
    !conversationParts(root, "button").some((line) =>
      line.getAttribute("aria-label")?.startsWith("Ran pnpm test"),
    )
  ) {
    return "a command tool line";
  }
  const headings = conversationParts(root, "article > button");
  const edit = headings.findLast((line) =>
    [...line.children].some((part) => part.textContent === "Edit"),
  );
  if (!edit) return "an edit line";
  const closing = conversationParts(root, 'article[aria-label="Fake agent"]').at(-1);
  if (!closing || !follows(closing, edit)) return "the closing agent message after the edit";
  const changes = headings.find((line) => /^\d+ files? changed/.test(line.textContent ?? ""));
  if (!changes || !follows(changes, closing)) return "the changed files after the closing message";
  return null;
}

function finishedTurnMissing(): string | null {
  openSteps(document);
  return defaultTurnMissing(document);
}

function stepsRan(command: string): number {
  openSteps(document);
  return ranCount(document, command);
}

function replyStreaming(root: ParentNode): boolean {
  const slow = conversationParts(root, 'article[aria-label="You"]').findLast((message) =>
    message.textContent?.includes("slow"),
  );
  if (!slow) return false;
  return conversationParts(root, 'article[aria-label="Fake agent"]').some(
    (message) => follows(message, slow) && message.textContent?.includes("Working"),
  );
}

function stoppedShown(root: ParentNode): boolean {
  return conversationParts(root, 'article[aria-label="Stopped"]').length > 0;
}

function messageField(root: ParentNode): HTMLTextAreaElement | null {
  return root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
}

function sendButton(root: ParentNode): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>('button[aria-label="Send"]');
}

function stopButton(root: ParentNode): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>('button[aria-label="Stop"]');
}

const modelReply = "Running the model fake-large at the thinking level high.";

/** The first row of the waiting messages above the composer of the kind. */
export function queueRow(root: ParentNode, kind: "steer" | "follow-up"): HTMLElement | null {
  return root.querySelector<HTMLElement>(
    `${sessionViewSelector} ul[aria-label="Queued messages"] li[data-kind="${kind}"]:not([hidden] *)`,
  );
}

function queueRowCount(root: ParentNode): number {
  return root.querySelectorAll(`${sessionViewSelector} ul[aria-label="Queued messages"] li`).length;
}

function waitingLineShown(root: ParentNode): boolean {
  const lines = root.querySelectorAll<HTMLElement>(`${sessionViewSelector} p`);
  return [...lines].some((line) => line.textContent?.startsWith("Queued messages wait."));
}

function sendNowButton(row: ParentNode): HTMLButtonElement | null {
  const buttons = [...row.querySelectorAll("button")];
  return buttons.find((button) => button.textContent === "Send now") ?? null;
}

/** How many of the user's messages in the conversation are exactly this text. */
function userMessageCount(root: ParentNode, text: string): number {
  return conversationParts(root, 'article[aria-label="You"] [data-quote-body]').filter(
    (body) => body.textContent === text,
  ).length;
}

function agentReplyShown(root: ParentNode, text: string): boolean {
  return conversationParts(root, 'article[aria-label="Fake agent"]').some((message) =>
    message.textContent?.includes(text),
  );
}

function contextMeter(root: ParentNode): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>('button[aria-label^="Context: "]');
}

/** The meter's whole percentage, such as "42%", or null while it says the figure is not known. */
function contextPercentShown(root: ParentNode): string | null {
  const name = contextMeter(root)?.getAttribute("aria-label");
  return name ? (/^Context: (\d+%) used$/.exec(name)?.[1] ?? null) : null;
}

function contextPopover(root: ParentNode): HTMLElement | null {
  return root.querySelector<HTMLElement>('[role="dialog"][aria-label="Context"]');
}

function popoverButton(popover: ParentNode, name: string): HTMLButtonElement | null {
  const buttons = popover.querySelectorAll<HTMLButtonElement>("button");
  return [...buttons].find((button) => button.textContent === name) ?? null;
}

function popoverPercentShown(popover: ParentNode): boolean {
  return [...popover.querySelectorAll("p")].some((line) =>
    /^\d+% of the context used$/.test(line.textContent ?? ""),
  );
}

/** Whether the conversation holds a compaction line with exactly these words. */
function compactionShown(root: ParentNode, words: string): boolean {
  return conversationParts(root, "[data-words]").some((line) => line.textContent === words);
}

function dialogTitled(root: ParentNode, title: string): HTMLElement | null {
  for (const dialog of root.querySelectorAll<HTMLElement>('[role="dialog"]')) {
    const label = dialog.getAttribute("aria-labelledby");
    const heading = label ? dialog.ownerDocument.getElementById(label) : null;
    if (heading?.textContent === title) return dialog;
  }
  return null;
}

function addProjectButton(root: ParentNode): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(
    'aside[aria-label="Sidebar"] button[aria-label="Add folder"]',
  );
}

function projectRowShown(root: ParentNode, name: string): boolean {
  const page = settingsPage(root, "Folders");
  if (!page) return false;
  for (const group of page.querySelectorAll("section[aria-labelledby]")) {
    const heading = page.ownerDocument.getElementById(group.getAttribute("aria-labelledby")!);
    if (heading?.textContent !== "Folders") continue;
    return [...group.querySelectorAll("span")].some((span) => span.textContent === name);
  }
  return false;
}

function settingsButton(root: ParentNode): HTMLButtonElement | null {
  return root.querySelector<HTMLButtonElement>(
    'aside[aria-label="Sidebar"] button[aria-label="Settings"]',
  );
}

function settingsPageButton(root: ParentNode, title: string): HTMLButtonElement | null {
  const buttons = root.querySelectorAll<HTMLButtonElement>(
    'nav[aria-label="Settings pages"] button',
  );
  return [...buttons].find((button) => button.textContent === title) ?? null;
}

function settingsPage(root: ParentNode, title: string): HTMLElement | null {
  return root.querySelector<HTMLElement>(`[data-settings-page][aria-label="${title}"]`);
}

/** The colour behind an element, which may have none of its own. */
function backgroundOf(element: HTMLElement): string {
  for (let at: HTMLElement | null = element; at; at = at.parentElement) {
    const { backgroundColor } = getComputedStyle(at);
    if (backgroundColor !== "rgba(0, 0, 0, 0)") return backgroundColor;
  }
  return "";
}

/** Chooses a page of the open settings, whose list is behind a button in a narrow window. */
async function openSettingsPage(title: string) {
  const list = () =>
    document.querySelector<HTMLButtonElement>("[data-settings-page] button[data-settings-picker]");
  await until(
    () => settingsPageButton(document, title) !== null || list() !== null,
    "the settings to open",
  );
  if (!settingsPageButton(document, title)) {
    list()!.click();
    await until(() => settingsPageButton(document, title) !== null, `the ${title} page's button`);
  }
  settingsPageButton(document, title)!.click();
}

/** Opens a page of speech, which the page "Dictation and voice" leads to. */
async function openSpeechPage(title: string) {
  await openSettingsPage("Dictation and voice");
  const row = () =>
    settingsPage(document, "Dictation and voice")?.querySelector<HTMLButtonElement>(
      `[data-setting-name="${title}"] button`,
    );
  await until(() => !!row(), `the ${title} row of Dictation and voice`);
  row()!.click();
}

function untilStill() {
  return until(
    () =>
      !document.querySelector("[data-starting-style], [data-ending-style]") &&
      !document.getAnimations().some((animation) => animation instanceof CSSTransition),
    "every transition to end",
  );
}

/**
  Takes pictures until two in a row are the same and as wanted. A picture can be of a frame from
  before the last change of the page.
*/
async function pictured(
  take: () => Promise<string[]>,
  wanted: (colours: string[]) => boolean,
  what: string,
) {
  sayWait(what);
  let last = "";
  let colours: string[] = [];
  let same = false;
  const deadline = performance.now() + 10_000;
  while (!same || !wanted(colours)) {
    if (performance.now() > deadline) throw new Error(`Timed out: ${what}`);
    colours = await take();
    same = colours.join() === last;
    last = colours.join();
  }
  return colours;
}

async function checkAgentUnderPointer(channel: SmokeChannel) {
  if (!matchMedia("(hover: hover)").matches) throw new Error("The window has no hover colours");
  await openSettingsPage("Agents");
  const name = () =>
    settingsPage(document, "Agents")?.querySelector<HTMLElement>("[data-agent-focus]");
  await until(() => !!name(), "the agents in Settings");
  await untilStill();
  const agent = name()!;
  const colours = () => {
    const { x, y, width, height } = agent.getBoundingClientRect();
    return channel.coloursIn({
      x: Math.ceil(x),
      y: Math.ceil(y),
      width: Math.floor(width) - 1,
      height: Math.floor(height) - 1,
    });
  };
  const plain = backgroundOf(settingsPage(document, "Agents")!);
  await pictured(colours, ([background]) => background === plain, "a picture of an agent");
  const { x, y, width, height } = agent.getBoundingClientRect();
  await channel.hover(x + width / 2, y + height / 2);
  await until(() => agent.matches(":hover"), "the pointer to be over an agent");
  await untilStill();
  const [, ...others] = await pictured(
    colours,
    ([background]) => background !== plain,
    "a picture of the agent under the pointer",
  );
  if (others.length === 0) throw new Error("The name of an agent disappears under the pointer");
}

async function checkNotifications(step: SmokeChannel["step"]) {
  step("Notifications");
  await openSettingsPage("Notifications");
  await until(() => {
    const page = settingsPage(document, "Notifications");
    if (!page) return false;
    const selects = page.querySelectorAll('[role="combobox"][aria-labelledby]');
    const names = [...selects].map(
      (select) => document.getElementById(select.getAttribute("aria-labelledby")!)?.textContent,
    );
    return [
      "An agent asks for approval",
      "An agent has a question",
      "An agent finishes",
      "An agent fails",
    ].every((name) => names.includes(name));
  }, "the Notifications page to show a choice for each kind");
}

function dictationModels(root: ParentNode): string[] {
  const page = settingsPage(root, "Dictation");
  if (!page) return [];
  const radios = page.querySelectorAll('[role="radiogroup"][aria-label="Model"] [role="radio"]');
  return [...radios].map((radio) => {
    const name = radio.getAttribute("aria-labelledby");
    return (name ? page.ownerDocument.getElementById(name)?.textContent : null) ?? "";
  });
}

function engineShown(root: ParentNode): boolean {
  const page = settingsPage(root, "Dictation");
  return !!page?.querySelector('[data-setting-name="Run the model on"]');
}

async function checkDictation() {
  await openSpeechPage("Dictation");
  await until(
    () => engineShown(document) && dictationModels(document).length > 0,
    "the Dictation page to show how the server turns speech into text, and its models",
  );
}

async function checkWordList() {
  await openSpeechPage("Word list");
  const page = () => settingsPage(document, "Word list");
  const term = "WhalesharkSmoke";
  const remove = () =>
    page()?.querySelector<HTMLButtonElement>('[aria-label="Delete ' + term + '"]');
  await until(
    () => !!page() && buttonWithText(page()!, "Add a word")?.disabled === false,
    "the personal word list",
  );
  buttonWithText(page()!, "Add a word")!.click();
  const input = () =>
    document.querySelector<HTMLInputElement>('input[aria-label="Word"]') ??
    fieldLabelled(document, "Word");
  await until(() => !!input(), "the word field");
  typeInto(input()!, term);
  await until(
    () =>
      !!dialogTitled(document, "Add a word") &&
      buttonWithText(dialogTitled(document, "Add a word")!, "Save")?.disabled === false,
    "an enabled Save button",
  );
  buttonWithText(dialogTitled(document, "Add a word")!, "Save")!.click();
  await until(() => !!remove(), "the saved word");
  remove()!.click();
  await until(() => !!buttonWithText(document, "Delete"), "the deletion confirmation");
  buttonWithText(document, "Delete")!.click();
  await until(
    () => !!page() && !remove() && !!page()?.textContent?.includes("No words yet."),
    "the empty personal word list",
  );
}

const filterCommand = "Show sessions from ";

function offeredFilters(root: ParentNode): HTMLElement[] {
  const palette = popup(root, "Command palette");
  const options = palette?.querySelectorAll<HTMLElement>('[role="option"]') ?? [];
  return [...options].filter((option) => option.textContent?.startsWith(filterCommand));
}

const paletteSearch = () =>
  popup(document, "Command palette")?.querySelector<HTMLInputElement>('input[role="combobox"]');

const filterNames = () =>
  offeredFilters(document).map((option) => option.textContent!.slice(filterCommand.length));

async function searchFilters() {
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", { key: "k", ctrlKey: true, bubbles: true }),
  );
  await until(() => !!paletteSearch(), "the command palette");
  typeInto(paletteSearch()!, filterCommand.trim());
}

const paletteClosed = () =>
  until(() => !popup(document, "Command palette"), "the command palette to close");

/**
  Shows the sessions of one connection through the palette, which must offer exactly these. Ends
  when the page shows them: the palette offers every connection but the shown one.
*/
async function filterSessions(offered: string[], chosen: string) {
  await searchFilters();
  await until(
    () => filterNames().join() === offered.join(),
    () => `the palette to offer the sessions of ${offered.join()}, not "${filterNames().join()}"`,
  );
  offeredFilters(document)[filterNames().indexOf(chosen)]!.click();
  await paletteClosed();
  await searchFilters();
  await until(
    () => filterNames().length > 0 && !filterNames().includes(chosen),
    `the page to show the sessions of ${chosen}`,
  );
  paletteSearch()!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  await paletteClosed();
}

function buttonWithText(root: ParentNode, text: string): HTMLButtonElement | null {
  const buttons = root.querySelectorAll<HTMLButtonElement>("button");
  return [...buttons].find((button) => button.textContent === text) ?? null;
}

function fieldLabelled(root: ParentNode, label: string): HTMLInputElement | null {
  const fields = root.querySelectorAll<HTMLInputElement>("input");
  return (
    [...fields].find((field) =>
      [...(field.labels ?? [])].some((element) => element.textContent === label),
    ) ?? null
  );
}

const smokeHost = "127.0.0.1";

async function checkCleanup() {
  await openSettingsPage("Worktrees");
  const open = () => {
    const page = settingsPage(document, "Worktrees");
    return page && buttonWithText(page, "Look at them…");
  };
  await until(() => open()?.disabled === false, "the worktree cleanup button in Worktrees");
  open()!.click();
  const dialog = () => dialogTitled(document, "Clean up worktrees");
  await until(
    () => !!dialog()?.textContent?.includes("No worktree is ready to clean up."),
    "an empty worktree cleanup plan",
  );
  buttonWithText(dialog()!, "Close")!.click();
  await until(() => !dialog(), "the worktree cleanup dialog to close");
}

async function checkMachines(channel: SmokeChannel, packaged: boolean) {
  const local = await channel.machineName();
  if (!local || local === "This computer")
    throw new Error("The server's machine has no name of its own");
  const here = `${local} (this computer)`;
  const overSsh = `${local} (${smokeHost})`;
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
            ?.textContent?.includes("On " + name + ", connected"),
        ),
      )
    );
  }
  const directoryShown = () =>
    connectedToMachine(document) &&
    (packaged ? sessionRowCount(document) === 0 : onlySmokeSessionShown(document));
  await openSettingsPage("Connections");
  const addButton = () => {
    const page = settingsPage(document, "Connections");
    return page && buttonWithText(page, "Add a connection…");
  };
  await until(() => addButton() !== null, "the Connections page's Add a connection button");
  addButton()!.click();
  const dialog = () => dialogTitled(document, "Add a connection");
  await until(() => dialog() !== null, "the connection dialog");
  const host = fieldLabelled(dialog()!, "Host");
  if (!host) throw new Error("The connection dialog has no Host field");
  typeInto(host, smokeHost);
  await until(
    () => buttonWithText(dialog()!, "Save")?.disabled === false,
    "the Save button to take the typed connection",
  );
  buttonWithText(dialog()!, "Save")!.click();
  await until(() => dialog() === null, "the connection dialog to close");
  const ready = () => dialogTitled(document, `${overSsh} is ready`);
  await until(() => ready() !== null, `the page that says that ${overSsh} is ready`, turnTimeoutMs);
  buttonWithText(ready()!, "Done")!.click();
  await until(() => ready() === null, "the page of the added computer to close");
  await until(
    () => copies(here, overSsh),
    "the directory of the machine reached over SSH beside the one of this computer",
  );
  await filterSessions([here, overSsh], overSsh);
  await until(() => directoryShown() && copies(overSsh), `the directory of ${overSsh} alone`);
  addProjectButton(document)!.click();
  const add = () => dialogTitled(document, "Add folder");
  const elsewhere = `Look elsewhere on ${overSsh}`;
  await until(
    () => !!add() && buttonWithText(add()!, elsewhere)?.disabled === false,
    "the Add folder dialog for the stand-in SSH machine",
  );
  buttonWithText(add()!, elsewhere)!.click();
  const browser = () => dialogTitled(document, elsewhere);
  await until(() => {
    const listing = browser()?.querySelector('[role="listbox"]');
    return (
      !!listing?.getAttribute("aria-label")?.endsWith(" on " + overSsh) &&
      !!listing.querySelector('[role="option"][aria-label^="' + smokeProjectName + '"]')
    );
  }, "the home folder on the stand-in SSH machine");
  buttonWithText(browser()!, "Cancel")!.click();
  await until(() => browser() === null, "the remote folder browser to close");
  add()!.querySelector<HTMLButtonElement>('button[aria-label="Close"]')!.click();
  await until(() => add() === null, "the Add folder dialog to close");
  const everyone = "all connections";
  await filterSessions([everyone, here], everyone);
  await until(() => copies(here, overSsh), "both copies under all connections");
  await filterSessions([here, overSsh], here);
  await until(() => directoryShown() && copies(here), `the directory of ${here} again`);
}

/**
  The check runs in the preload's isolated world, so the page's own handlers see the change as
  they see typing: an input event on a new value.
*/
function typeInto(field: HTMLInputElement | HTMLTextAreaElement, text: string) {
  field.focus();
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

function pressEnter(field: HTMLInputElement | HTMLTextAreaElement, alt: boolean) {
  field.focus();
  field.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", altKey: alt, bubbles: true, cancelable: true }),
  );
}

async function checkAddProject(channel: SmokeChannel) {
  const folder = await channel.projectFolder();
  if (!folder.endsWith(`/${smokeProjectName}`)) {
    throw new Error(`The smoke check got no ${smokeProjectName} folder, but "${folder}"`);
  }
  await until(() => addProjectButton(document) !== null, "the sidebar's Add folder button");
  addProjectButton(document)!.click();
  await until(() => dialogTitled(document, "Add folder") !== null, "the Add folder dialog");
  const dialog = dialogTitled(document, "Add folder")!;
  const field = dialog.querySelector<HTMLInputElement>('input[aria-label^="A folder"]');
  if (!field) throw new Error("The Add folder dialog has no field");
  typeInto(field, folder);
  const row = () => buttonWithText(dialog, smokeProjectName);
  await until(() => row()?.disabled === false, "the typed folder to be found");
  row()!.click();
  try {
    await until(
      () =>
        dialogTitled(document, "Add folder") === null &&
        viewPickerText(document, "new-session", "Folder")?.includes(smokeProjectName) === true,
      `a new session in ${smokeProjectName}`,
    );
  } catch (error) {
    const said = dialog.querySelector('[role="alert"]')?.textContent;
    if (!said) throw error;
    throw new Error(`Adding ${folder} failed: ${said}`, { cause: error });
  }
  await untilStill();
  settingsButton(document)!.click();
  await openSettingsPage("Folders");
  await until(
    () => projectRowShown(document, smokeProjectName),
    `the Folders page to show a row named ${smokeProjectName}`,
  );
}

const turnTimeoutMs = 30_000;

/** Base UI's Select opens on a mouse button going down, and takes an option on a press that began on it. */
async function choose(picker: HTMLElement, label: string) {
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

async function openPopup(trigger: () => HTMLElement | null, label: string) {
  await until(() => trigger() !== null, `the button that opens ${label}`);
  trigger()!.click();
  await until(() => popup(document, label) !== null, `${label} to open`);
  return popup(document, label)!;
}

async function closePopup(label: string) {
  popup(document, label)!.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }),
  );
  await until(() => popup(document, label) === null, `${label} to close`);
}

/** The button of a popup that starts with the label and can be chosen. */
function choiceIn(popup: ParentNode, label: string): HTMLButtonElement | null {
  const buttons = popup.querySelectorAll<HTMLButtonElement>("button[aria-pressed]:enabled");
  return [...buttons].find((button) => button.textContent?.trim().startsWith(label)) ?? null;
}

/** Opens the choices of a picker, takes the one that `find` gives and waits until it is shown. */
async function chooseIn(
  view: View,
  name: string,
  label: string,
  find: (choices: ParentNode) => HTMLElement | null = (choices) => choiceIn(choices, label),
) {
  const choices = await openPopup(() => choicePicker(document, view, name), name);
  await until(() => find(choices) !== null, `the choice of ${label} in ${name}`);
  find(choices)!.click();
  const shown = () => choicePickerText(document, view, name);
  await until(
    () => shown()?.includes(label) === true,
    () => `${name} to show ${label}, not "${shown()}"`,
  );
  if (popup(document, name)) await closePopup(name);
}

const chooseMode = (view: View, label: string) =>
  chooseIn(view, "Permissions", label, (choices) =>
    choices.querySelector<HTMLElement>(
      `[aria-label="Permission mode"] button[aria-label^="${label}:"]:not([aria-disabled])`,
    ),
  );

async function chooseModel(view: View, model: string, level: string) {
  await chooseIn(view, agentPickerLabel, model);
  await until(() => popup(document, agentPickerLabel) === null, `${agentPickerLabel} to close`);
  await chooseIn(view, "Effort", level);
}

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

async function answerRequest(title: string, button: string) {
  await until(
    () => requestTitle(document) === title && requestButton(document, button) !== null,
    () => `the request card to show "${title}" with ${button}, not "${requestTitle(document)}"`,
    turnTimeoutMs,
  );
  requestButton(document, button)!.click();
  await until(() => requestTitle(document) === null, `the card "${title}" to go`, turnTimeoutMs);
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

async function untilDone(what: string) {
  await until(() => smokeSessionState(document) === "Done", what, turnTimeoutMs);
}

async function checkModelStart() {
  await chooseModel("new-session", "Fake large", "High");
  await sendFromComposer("model");
  await answerRequest("Trust this folder?", "Trust");
  await until(() => onlySmokeSessionShown(document), "the sidebar to show only the smoke session");
  await untilDone("the model reply to end");
  await until(
    () => agentReplyShown(document, modelReply),
    `the reply to name the model and the level: ${modelReply}`,
    turnTimeoutMs,
  );
}

function seenOnAnyChange(condition: () => boolean, what: string, timeoutMs: number) {
  sayWait(what);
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

function sentAttachments(root: ParentNode, hashes: readonly string[]) {
  const message = conversationParts(root, 'article[aria-label="You"]').findLast((entry) =>
    entry.textContent?.startsWith("attachments"),
  );
  return (
    !!message &&
    !!message.querySelector('button[aria-label="Open picture, dot.png"] img') &&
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
    "the sent picture, the chip of the other file and both hashes in the reply",
    turnTimeoutMs,
  );
  pressEnter(field, false);
  await received;
}

function buildNoticeShown(root: ParentNode) {
  return conversationParts(root, '[role="note"][aria-label="Session notice"]').some(
    (note) =>
      note.textContent === "The build passed." &&
      note.querySelector("strong")?.textContent === "build",
  );
}

export function secretProvided(root: ParentNode, hash: string) {
  const line = conversationParts(root, "article").findLast(
    (article) => article.textContent === "You gave a secret",
  );
  const reply = conversationParts(root, 'article[aria-label="Fake agent"] [data-body]').at(-1);
  return !!line && !!reply && follows(reply, line) && reply.textContent?.includes(hash) === true;
}

async function checkSecretAnswer(action: "Provide" | "Decline") {
  await sendFromComposer("tools-secret");
  const field = () =>
    document.querySelector<HTMLInputElement>(
      'section[aria-labelledby] input[type="password"][aria-label="Package registry token"]',
    );
  await until(
    () => requestTitle(document) === "Give Fake agent a secret?" && field() !== null,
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
  await until(() => requestButton(document, action) !== null, action);
  requestButton(document, action)!.click();
  await Promise.resolve();
  const pending = field();
  if (!pending?.disabled) throw new Error("Expected a pending secret answer");
  // Chromium only runs editing commands on an enabled field.
  pending.disabled = false;
  pending.focus();
  document.execCommand("undo");
  const empty = !pending.value;
  document.execCommand("redo");
  pending.disabled = true;
  if (!empty || pending.value) throw new Error(`Expected a fresh secret field after ${action}`);
  await until(() => requestTitle(document) === null, "the secret card to go", turnTimeoutMs);
  if (action === "Provide") {
    await until(
      () => smokeSessionState(document) === "Done" && secretProvided(document, hash),
      "the line of the secret and the hash in the last reply",
      turnTimeoutMs,
    );
  } else await untilDone("the declined secret request to finish");
}

export function backgroundHoldShown(root: ParentNode) {
  return (
    root
      .querySelector(`${sessionViewSelector} [data-activity]`)
      ?.textContent?.includes("In the background: pnpm build in the background until ") ?? false
  );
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
    smokeSessionRow(document)
      ?.getAttribute("aria-label")
      ?.includes("working in the background: pnpm build in the background");
  await until(
    () =>
      smokeSessionState(document) === "Working" &&
      marked() === true &&
      backgroundHoldShown(document) &&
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
      !backgroundHoldShown(document) &&
      userMessageCount(document, "tools-release") === 1,
    "the background mark to go",
    turnTimeoutMs,
  );
}

async function checkSteering() {
  await sendFromComposer("steps");
  await seenOnAnyChange(
    () => stepsRan("pnpm run step-1") === 1,
    "the first step to run",
    turnTimeoutMs,
  );
  // A fast agent takes the message before the row is drawn.
  const steeringRow = seenOnAnyChange(
    () => queueRow(document, "steer") !== null || userMessageCount(document, "left") === 1,
    'a "steer" row or the message in the conversation',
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

async function checkQueue() {
  const defaults = userMessageCount(document, "default");
  await sendFromComposer("slow");
  await until(() => replyStreaming(document), "the slow reply to start streaming", turnTimeoutMs);
  typeInto(messageField(document)!, "default");
  pressEnter(messageField(document)!, true);
  await until(() => queueRow(document, "follow-up") !== null, 'a "follow-up" row', turnTimeoutMs);
  await until(() => stopButton(document) !== null, "the Stop button");
  stopButton(document)!.click();
  await until(() => stoppedShown(document), 'the conversation to show "Stopped"');
  await until(() => smokeSessionState(document) === "Stopped", "the smoke session to be stopped");
  await until(() => waitingLineShown(document), "the line that says queued messages wait");
  await until(() => {
    const row = queueRow(document, "follow-up");
    return row !== null && sendNowButton(row) !== null;
  }, 'the "Send now" button of the follow-up row');
  sendNowButton(queueRow(document, "follow-up")!)!.click();
  await until(
    () => userMessageCount(document, "default") === defaults + 1 && queueRowCount(document) === 0,
    "the queued `default` to run",
    turnTimeoutMs,
  );
  await untilDone("the queued `default` turn to end");
}

const summaryLabel = "Session summary";

const summaryText = (root: ParentNode) =>
  root.querySelector(`[aria-label="${summaryLabel}"]:is(aside, [role="dialog"])`)?.textContent ??
  "";

/** Shows the session's summary while it runs a check, also in a window with no room for the card. */
async function withSummary(check: () => Promise<void>) {
  const beside = document.querySelector(`aside[aria-label="${summaryLabel}"]`) !== null;
  const button = () => document.querySelector<HTMLElement>(`button[aria-label="${summaryLabel}"]`);
  if (!beside) await openPopup(button, summaryLabel);
  await check();
  if (popup(document, summaryLabel)) await closePopup(summaryLabel);
}

async function showContextUsage() {
  const section = () =>
    document.querySelector(`[aria-label="${summaryLabel}"] [data-summary-section]`);
  await until(() => !!section(), "the session summary to show its sections");
  section()!.dispatchEvent(
    new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
  );
  const choice = () =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitemcheckbox"]')].find(
      (item) => item.textContent === "Context usage",
    );
  await until(
    () => choice()?.getAttribute("aria-checked") === "false",
    "Context usage to be off by default",
  );
  choice()!.click();
  await until(
    () => choice()?.getAttribute("aria-checked") === "true",
    "Context usage to be checked",
  );
  pressKey(choice()!, "Escape");
  await until(() => !choice(), "the summary menu to close");
}

async function checkCompaction() {
  await showContextUsage();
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
  sayWait(what);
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

  const pinned = rowActionSeen(() => smokeSessionPinned(document), "the row to say pinned");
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

export function completedWorktreeRow(root: ParentNode) {
  const rows = root.querySelectorAll<HTMLElement>(
    'aside[aria-label="Sidebar"] button[data-row-id][aria-current="page"]',
  );
  return [...rows].find(
    (row) => sessionRowLabel.exec(row.getAttribute("aria-label") ?? "")?.[2] === "Done",
  );
}

const baseList = "Choose a base branch";
const folderOrWorktree = "Folder or worktree";
const projectFolder = "In the folder";

async function checkWorktree() {
  newSessionButton(document)!.click();
  await until(
    () => viewPickerText(document, "new-session", "Folder") !== null,
    "the folder picker",
  );
  if (!viewPickerText(document, "new-session", "Folder")?.includes(smokeSessionName))
    await choosePicker("new-session", "Folder", smokeSessionName);
  await until(
    () => agentPickerText(document, "new-session")?.includes(smokeAgentName) === true,
    "the fake agent",
  );
  await until(
    () =>
      viewPicker(document, "new-session", folderOrWorktree)?.hasAttribute("data-disabled") ===
      false,
    "the choice of a folder or a worktree (Git 2.34.0 or newer is required)",
  );
  await choosePicker("new-session", folderOrWorktree, "In a new worktree");
  const base = () => viewPicker(document, "new-session", "Base");
  await openPopup(base, baseList);
  await until(
    () =>
      !!popup(document, baseList)?.querySelector(
        '[role="option"][aria-selected="true"][aria-label$=" Current"]',
      ),
    "the checked out branch as the base",
  );
  await closePopup(baseList);
  await sendFromComposer("default");
  await until(
    () =>
      sessionRowCount(document) === 2 &&
      document.querySelector(sessionViewSelector) !== null &&
      !!completedWorktreeRow(document),
    "a second session with its turn done",
    turnTimeoutMs,
  );
  await withSummary(() =>
    until(
      () => !!document.querySelector('button[aria-label="Branch whaleshark/default"]'),
      "the summary to name the branch whaleshark/default",
    ),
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
  await until(
    () =>
      !pane.querySelector('[role="tab"], .xterm') &&
      !!pane.querySelector('button[aria-label="New terminal"]:enabled'),
    "the terminal to close and the pane to offer a new one",
  );
  pane.querySelector<HTMLButtonElement>('button[aria-label="Close bottom pane"]')!.click();
}

export const smokeGitFile = "long-filename-".repeat(9) + "notes.txt";

async function checkGitButtons() {
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "G",
      code: "KeyG",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
    }),
  );
  const action = (verb: string) =>
    document.querySelector<HTMLButtonElement>(
      `aside[aria-label="Tools"] button[aria-label="${verb} ${smokeGitFile}"]`,
    );
  await until(() => !!action("Stage"), "the long file in Git");
  await untilStill();
  const viewport = action("Stage")!.closest<HTMLElement>('[data-viewport][aria-label="Files"]')!;
  const pane = viewport.closest<HTMLElement>("aside")!;
  const inner = pane.firstElementChild as HTMLElement;
  const width = pane.style.width;
  const innerWidth = inner.style.width;
  try {
    pane.style.width = inner.style.width = `${inner.offsetWidth + 375 - viewport.clientWidth}px`;
    for (const verb of ["Stage", "Unstage"]) {
      await until(() => !!action(verb) && !action(verb)!.disabled, `${verb} to be available`);
      const button = action(verb)!;
      const area = viewport.getBoundingClientRect();
      const rect = button.getBoundingClientRect();
      if (
        viewport.clientWidth !== 375 ||
        viewport.scrollWidth > 375 ||
        rect.left < area.left ||
        rect.right > area.right ||
        getComputedStyle(button).opacity === "0" ||
        !button.contains(
          document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2),
        )
      )
        throw new Error(`${verb} is not visible and clickable in the 375px Git list`);
      button.click();
    }
    await until(() => !!action("Stage"), "the file to return to Changes");
  } finally {
    pane.style.width = width;
    inner.style.width = innerWidth;
    document
      .querySelector<HTMLButtonElement>('button[aria-label="Tools pane"][aria-pressed="true"]')
      ?.click();
  }
}

/** Long enough for a request to come to a server on this computer. */
const visitMs = 300;

/** Draws a page that tries to get out, as the app cleans it and as it is, and presses its links. */
async function checkClosedPage(channel: SmokeChannel) {
  document.body.dispatchEvent(
    new KeyboardEvent("keydown", {
      key: "E",
      code: "KeyE",
      ctrlKey: true,
      shiftKey: true,
      bubbles: true,
    }),
  );
  const tools = () => document.querySelector<HTMLElement>('aside[aria-label="Tools"]');
  const search = () => tools()?.querySelector<HTMLInputElement>("[data-files-search]");
  await until(() => !!search(), "the search field of Files");
  typeInto(search()!, smokePageFile);
  const found = () => tools()?.querySelector<HTMLButtonElement>(`[title="${smokePageFile}"]`);
  await until(() => !!found(), "the HTML file in Files");
  (found()!.closest("button") ?? found())!.click();
  const frame = () => tools()?.querySelector<HTMLIFrameElement>("[data-file-viewer] iframe");
  await until(() => !!frame()?.srcdoc.includes("Before"), "the HTML file as a page");

  const before = await channel.visits();
  const told: unknown[] = [];
  const listen = (event: MessageEvent) => told.push(event.data);
  window.addEventListener("message", listen);
  const place = `${location.href} ${document.title}`;
  const look = () => {
    const { x, y, width, height } = frame()!.getBoundingClientRect();
    return channel.coloursIn({
      x: Math.ceil(x),
      y: Math.ceil(y),
      width: Math.floor(width) - 1,
      height: Math.floor(height) - 1,
    });
  };
  const shows = (colour: string, what: string) => pictured(look, ([most]) => most === colour, what);
  const press = async (row: (typeof pressed)[number]) => {
    const { x, y } = frame()!.getBoundingClientRect();
    await channel.press(x + 100, y + (pressed.indexOf(row) + 0.5) * pressHeight);
  };
  const nothingCame = async (what: string, connections: boolean) => {
    await new Promise((resolve) => setTimeout(resolve, visitMs));
    const now = await channel.visits();
    const wrong =
      now.requests.length > 0
        ? `asked for ${now.requests.join(", ")}`
        : connections && now.connections > 0
          ? "connected to a server"
          : now.windows !== before.windows
            ? "opened a window"
            : told.length > 0 || (await look()).includes(closedPageColours.script)
              ? "ran a script"
              : `${location.href} ${document.title}` !== place
                ? "changed the window of the app"
                : undefined;
    if (wrong) throw new Error(`${what} ${wrong}`);
  };
  const { top, part } = closedPageColours;
  const hostile = hostilePage(before.address, location.href);

  await channel.writePage(hostile);
  window.dispatchEvent(new Event("focus"));
  await until(() => !!frame()?.srcdoc.includes("about:srcdoc#part"), "the changed page by itself");
  await shows(top, "the top of the cleaned page");
  await nothingCame("The cleaned page", true);
  await press("part");
  await shows(part, "the part of the cleaned page that a link leads to");
  for (const row of pressed.slice(1)) {
    await press(row);
    await nothingCame(`The cleaned page, at its link "${row}",`, true);
    await shows(part, `the cleaned page after its link "${row}"`);
  }

  const app = frame()!.srcdoc;
  for (const row of pressed) {
    const drawn = new Promise((resolve) =>
      frame()!.addEventListener("load", resolve, { once: true }),
    );
    frame()!.srcdoc = `${withPage(app, hostile)}<!-- ${row} -->`;
    await drawn;
    await nothingCame("The page as it is", false);
    await press(row);
    await nothingCame(`The page as it is, at its link "${row}",`, false);
  }
  window.removeEventListener("message", listen);
  document
    .querySelector<HTMLButtonElement>('button[aria-label="Tools pane"][aria-pressed="true"]')
    ?.click();
}

async function checkSession(channel: SmokeChannel) {
  const { step } = channel;
  step("New session");
  await until(() => newSessionButton(document) !== null, "the sidebar's New session button");
  newSessionButton(document)!.click();
  await until(
    () => viewPickerText(document, "new-session", "Folder")?.includes(smokeSessionName) === true,
    () =>
      `the folder picker to show ${smokeSessionName}, not "${viewPickerText(document, "new-session", "Folder")}"`,
  );
  await until(
    () => agentPickerText(document, "new-session")?.includes("Fake agent") === true,
    () => `the agent picker to show Fake agent, not "${agentPickerText(document, "new-session")}"`,
  );
  await chooseMode("new-session", "Ask for everything");
  await until(
    () => viewPickerText(document, "new-session", folderOrWorktree) === projectFolder,
    "the folder itself as the first choice",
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
    () => finishedTurnMissing() === null && smokeSessionState(document) === "Done",
    () => `the conversation to show ${finishedTurnMissing() ?? "the session done"}`,
    turnTimeoutMs,
  );
  step("Decline secret");
  await checkSecretAnswer("Decline");
  step("Session list");
  await checkSessionList();
  step("Allow once");
  await sendFromComposer("approval");
  await answerRequest("Install the packages for this folder?", "Allow");
  await until(
    () => stepsRan(approvalCommand) === 1 && smokeSessionState(document) === "Done",
    "the approved command to run and the smoke session to be done",
    turnTimeoutMs,
  );
  step("Full access");
  await chooseMode("session", "Full access");
  await sendFromComposer("approval");
  await until(
    () => {
      if (requestTitle(document) !== null) {
        throw new Error(`In Full access, the card asked "${requestTitle(document)}"`);
      }
      return stepsRan(approvalCommand) === 2 && smokeSessionState(document) === "Done";
    },
    "the command to run without a request and the smoke session to be done",
    turnTimeoutMs,
  );
  step("Queue");
  await checkQueue();
  step("Compaction");
  await withSummary(checkCompaction);
  step("Agent tools");
  await checkAgentTools();
  step("Git");
  await checkGitButtons();
  step("Files");
  await checkClosedPage(channel);
  step("Terminal");
  await checkTerminal();
}

function clientRendered(root: ParentNode) {
  const main = root.querySelector('main[aria-label="Main"]');
  return (
    !!main &&
    main.querySelector("h1")?.textContent === "Add a connection" &&
    main.textContent.includes(
      "Whaleshark on Windows works with servers on your other computers over SSH.",
    ) &&
    !!fieldLabelled(main, "Host") &&
    buttonWithText(main, "Save")?.disabled === true &&
    !!buttonWithText(main, "Cancel")
  );
}

export function aboutVersion(version: string) {
  const [release, build] = version.split("+");
  return `Version ${release}${build ? `, own build (${build})` : ""} · `;
}

async function checkWindows(version: string) {
  if (sampleRowShown(document) || document.body.textContent.includes("This computer"))
    throw Error("Unexpected local or sample connection");
  settingsButton(document)!.click();
  await openSettingsPage("About");
  await until(() => {
    return !!settingsPage(document, "About")?.textContent.includes(aboutVersion(version));
  }, "About to show the app version");
  await openSettingsPage("Connections");
  await until(() => {
    const page = settingsPage(document, "Connections");
    return !!page && !!buttonWithText(page, "Add a connection…");
  }, "the empty Connections page");
  const page = settingsPage(document, "Connections")!;
  if (page.querySelector('[role="group"]') || /Pair Android|This computer/.test(page.textContent))
    throw Error("Unexpected local connection controls");
}

function instanceBadge() {
  const badge = document.querySelector('[role="note"][aria-label^="Instance "]');
  return badge?.getAttribute("aria-label") === "Instance " + badge?.textContent
    ? badge?.textContent
    : null;
}

export async function checkShell(channel: SmokeChannel, packaged = false, clientVersion?: string) {
  sayWait = (what) => channel.waitFor(what);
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
  if (!document.head.querySelector('script[type="module"][blocking~="render"]'))
    throw new Error("The window can paint before its colours are set");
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
    const shown = getComputedStyle(document.documentElement).backgroundColor;
    if (shown !== expectedWindow[scheme]) {
      throw new Error(`In ${scheme}, the window is ${shown}, not ${expectedWindow[scheme]}`);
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
    `the Connections button to say "Connected to" a server, not "${connectionText(document)}"`,
  );
  if (sampleRowShown(document)) throw new Error("A row from the sample set is shown");
  await until(() => {
    const capture = document.documentElement.dataset.microphone;
    if (capture === "failed")
      throw new Error("The fake microphone did not produce 3,200-sample chunks");
    return capture === "passed";
  }, "two 3,200-sample chunks from the fake microphone");
  if (!packaged) await checkSession(channel);
  channel.step("Add folder");
  await checkAddProject(channel);
  channel.step("Dictation");
  await checkDictation();
  if (!packaged) {
    channel.step("Word list");
    await checkWordList();
  }
  if (!packaged) {
    channel.step("Agents");
    await checkAgentUnderPointer(channel);
  }
  await checkNotifications(channel.step);
  if (!packaged) {
    channel.step("Worktree cleanup");
    await checkCleanup();
  }
  channel.step("Machines");
  await checkMachines(channel, packaged);
  if (!packaged) {
    channel.step("Worktree");
    await checkWorktree();
    channel.step("Subagents");
    newSessionButton(document)!.click();
    await until(
      () =>
        viewPickerText(document, "new-session", "Folder")?.includes(smokeSessionName) === true &&
        agentPickerText(document, "new-session")?.includes(smokeAgentName) === true,
      "the fake parent folder and agent",
    );
    await chooseMode("new-session", "Full access");
    await choosePicker("new-session", folderOrWorktree, projectFolder);
    await sendFromComposer("tools-subagent");
    await until(
      () => userMessageCount(document, "tools-subagent") === 1,
      "the fake parent’s start message",
      turnTimeoutMs,
    );
    const familyArrow = (label: "Show" | "Hide") =>
      document.querySelector<HTMLButtonElement>(
        `aside button[aria-label^="${label} subagents of "]`,
      );
    const child = () =>
      document.querySelector<HTMLButtonElement>(
        'aside button[data-row-id][aria-label^="Check the folder,"]',
      );
    await until(
      () => !!familyArrow("Hide") && !!child(),
      () =>
        `the fake parent to unfold by itself (rows ${sessionRowCount(document)}, request ${requestTitle(document) ?? "none"}, state ${document.querySelector('aside button[data-row-id][aria-current="page"]')?.getAttribute("aria-label")?.slice(0, 160)})`,
      turnTimeoutMs,
    );
    familyArrow("Hide")!.click();
    await until(() => !!familyArrow("Show") && !child(), "the fake parent to fold");
    familyArrow("Show")!.click();
    await until(() => !!familyArrow("Hide") && !!child(), "the fake parent to unfold again");
    child()!.click();
    await until(
      () => !!child()?.hasAttribute("aria-current"),
      "the child conversation",
      turnTimeoutMs,
    );
    await withSummary(() =>
      until(
        () => summaryText(document).includes("Subagent of"),
        "the summary to name the parent",
        turnTimeoutMs,
      ),
    );
  }
  return instanceBadge();
}
