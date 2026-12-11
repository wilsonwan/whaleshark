/*
  The smoke check's side in the page. It runs in the preload's isolated world. It rejects
  when the shell does not render with its window controls and the sample sessions, a bundled
  font does not load, the canvas does not follow the system colour scheme, the Markdown
  sample session does not draw its highlighted code, the tool call sample session does not draw
  its tool lines and highlighted edit diffs or open a tool line's details, or the long sample
  session does not page in older items without moving what is on screen, or a message sent to
  the mock agent does not get a finished reply. The preload fails the run on any content
  security policy violation.
*/

export interface SmokeChannel {
  /** Asks the main process to switch the system colour scheme. */
  setColorScheme(scheme: "light" | "dark"): Promise<void>;
}

/** The canvas colour the app must show in each system scheme. */
export const expectedCanvas = {
  light: "rgb(255, 255, 255)",
  dark: "rgb(16, 18, 22)",
} as const;

/** The items in a page of the timeline. */
export const pageSize = 50;

export const bundledFonts = ["Geist Variable", "Geist Mono Variable"] as const;

/** A session row from the web app's sample set, which the app shows with no server. */
export const sampleRowTitle = "Release checklist v0.0.1";

/** The sample session that shows every Markdown element and highlighted code. */
export const markdownRowTitle = "Audit WebSocket reconnects";

/** The sample session with edits and tool lines, in the Needs you block. */
export const toolRowTitle = "Implement SSH tunnel reconnect";

/** The sample session with 2,000 items. */
export const longRowTitle = "Review container memory limits";

/** The message the smoke check sends. It names no script, so the default reply plays. */
export const smokeMessage = "Summarise where the release checklist stands.";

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

/** The Needs you block and a session row from the sample set. */
export function sessionsRendered(root: ParentNode) {
  const needsYou = root.querySelector('ul[aria-label="Needs you"]');
  const rows = [...root.querySelectorAll('ul[aria-label="Sessions"] button')];
  return (
    needsYou !== null &&
    needsYou.querySelector("button") !== null &&
    rows.some((row) => row.getAttribute("aria-label")?.startsWith(`${sampleRowTitle}, `))
  );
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

/** The sidebar row of a sample session, by its title, in the Sessions list or Needs you. */
export function sessionRow(root: ParentNode, title: string): HTMLElement | undefined {
  return [
    ...root.querySelectorAll<HTMLElement>(
      'ul[aria-label="Sessions"] button, ul[aria-label="Needs you"] button',
    ),
  ].find((row) => row.getAttribute("aria-label")?.startsWith(`${title}, `));
}

export function conversation(root: ParentNode): HTMLElement | null {
  return root.querySelector<HTMLElement>('section[aria-label="Conversation"]');
}

/** The items the open timeline holds. */
export function timelineItems(root: ParentNode): HTMLElement[] {
  return [...(conversation(root)?.querySelectorAll<HTMLElement>("article") ?? [])];
}

/** The tool lines that open, and the edit diffs highlighted, in the open timeline. */
export function toolCallsRendered(root: ParentNode) {
  const region = conversation(root);
  return {
    lines: region?.querySelectorAll("article button[aria-expanded]").length ?? 0,
    highlightedDiffs: region?.querySelectorAll("[data-line]").length
      ? region.querySelectorAll("[data-highlighted]").length
      : 0,
  };
}

/** The composer's text field. */
export function messageField(root: ParentNode): HTMLTextAreaElement | null {
  return root.querySelector<HTMLTextAreaElement>('textarea[aria-label="Message"]');
}

/** The composer's Send button, while it shows. */
export function sendButton(root: ParentNode): HTMLElement | null {
  return root.querySelector<HTMLElement>('[aria-label="Send"]');
}

/** Whether a session shows a sent message and is done with its reply. */
export function replyFinished(root: ParentNode, title: string, message: string) {
  const sent = timelineItems(root).some(
    (item) => item.getAttribute("aria-label") === "You" && item.textContent?.includes(message),
  );
  return sent && (sessionRow(root, title)?.getAttribute("aria-label")?.includes(", Done") ?? false);
}

/**
  How far apart, in pixels, the open session's column parts are: the timeline's, the approvals
  panel's and the composer's, by their left and right edges. Null while fewer than two show.
*/
export function columnSpread(root: ParentNode): number | null {
  const boxes = [...root.querySelectorAll<HTMLElement>('[data-view="session"] [data-column]')].map(
    (part) => part.getBoundingClientRect(),
  );
  if (boxes.length < 2) return null;
  const spread = (edges: number[]) => Math.max(...edges) - Math.min(...edges);
  return Math.max(spread(boxes.map((box) => box.left)), spread(boxes.map((box) => box.right)));
}

/** Types text into a field as a person would, so the page's own handlers see the change. */
function typeInto(field: HTMLTextAreaElement, text: string) {
  // The prototype's setter, so the value is set as typing sets it, not through any wrapper.
  Reflect.set(HTMLTextAreaElement.prototype, "value", text, field);
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/** The first item whose bottom is below the top of the view. */
export function firstOnScreen(region: HTMLElement): HTMLElement | undefined {
  const top = region.getBoundingClientRect().top;
  return [...region.querySelectorAll<HTMLElement>("article")].find(
    (item) => item.getBoundingClientRect().bottom > top,
  );
}

async function open(title: string) {
  const row = sessionRow(document, title);
  if (!row) throw new Error(`No sample session row for ${title}`);
  row.click();
  await until(() => conversation(document) !== null, `the conversation of ${title} to show`);
}

/** Opens the Markdown sample session, and waits for it to draw its highlighted code. */
async function checkMarkdown() {
  await open(markdownRowTitle);
  await until(
    () => (conversation(document)?.querySelectorAll("pre[data-highlighted]").length ?? 0) >= 5,
    "the Markdown session's code blocks to be highlighted",
  );
}

/**
  Opens the tool call sample session, waits for its tool lines and highlighted diffs, and opens
  a tool line's details.
*/
async function checkTools() {
  await open(toolRowTitle);
  await until(() => {
    const { lines, highlightedDiffs } = toolCallsRendered(document);
    return lines >= 3 && highlightedDiffs >= 2;
  }, "the tool session's tool lines and highlighted diffs");
  const line = conversation(document)!.querySelector<HTMLElement>(
    'article button[aria-expanded="false"][aria-controls]',
  );
  if (!line) throw new Error("No closed tool line to open");
  line.click();
  await until(() => line.getAttribute("aria-expanded") === "true", "a tool line's details to open");
  const details = document.getElementById(line.getAttribute("aria-controls")!);
  if (!details || details.hidden || !details.textContent) {
    throw new Error("A tool line opened with no details");
  }
}

/** Opens the long sample session, scrolls to the top, and checks that a page loads in place. */
async function checkPaging() {
  await open(longRowTitle);
  await until(() => timelineItems(document).length === pageSize, `${pageSize} items to show`);
  const region = conversation(document)!;
  // The user scrolls up: a wheel turn towards the start, then the scroll itself.
  region.dispatchEvent(new WheelEvent("wheel", { deltaY: -120, bubbles: true }));
  region.scrollTop = 0;
  const first = firstOnScreen(region);
  if (!first) throw new Error("No item is on screen at the top of the long session");
  const before = first.getBoundingClientRect().top;
  await until(
    () => timelineItems(document).length === 2 * pageSize,
    `${2 * pageSize} items to show`,
  );
  await new Promise((resolve) => requestAnimationFrame(resolve));
  const moved = Math.abs(first.getBoundingClientRect().top - before);
  if (!first.isConnected || moved > 1) {
    throw new Error(`The item first on screen moved by ${moved}px when older items loaded`);
  }
}

/**
  Opens a session that needs you, with a timeline long enough to scroll, and checks that the
  timeline, the approvals panel and the composer share one column.
*/
async function checkColumns() {
  await open(toolRowTitle);
  await until(() => {
    const region = conversation(document);
    return (
      document.querySelectorAll('[data-view="session"] [data-column]').length === 3 &&
      region !== null &&
      region.scrollHeight > region.clientHeight
    );
  }, "the timeline, long enough to scroll, the approvals panel and the composer to show");
  const spread = columnSpread(document)!;
  if (spread > 1) {
    throw new Error(`The timeline, the panel and the composer are ${spread}px off one column`);
  }
}

/** Opens an idle sample session, sends a message, and waits for the mock agent's reply to finish. */
async function checkConversation() {
  await open(sampleRowTitle);
  const field = messageField(document);
  if (!field) throw new Error("No composer in the session view");
  field.focus();
  typeInto(field, smokeMessage);
  await until(() => sendButton(document) !== null, "the Send button to show");
  sendButton(document)!.click();
  await until(
    () => replyFinished(document, sampleRowTitle, smokeMessage),
    "the mock agent's reply to finish",
    15_000,
  );
}

export async function checkShell(channel: SmokeChannel) {
  // The window controls show only when the web app accepts the preload's desktop interface.
  await until(() => shellRendered(document), "the shell and its window controls to render");
  await until(() => sessionsRendered(document), "the Needs you block and a sample session row");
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
  await checkMarkdown();
  await checkTools();
  await checkPaging();
  await checkColumns();
  await checkConversation();
}
