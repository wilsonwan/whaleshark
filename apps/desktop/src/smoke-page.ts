/*
  The smoke check's side in the page. It runs in the preload's isolated world, in an app
  connected to a real server on a temporary data folder. It rejects when the shell does not
  render with its window controls, a bundled font does not load, the canvas does not follow the
  system colour scheme, the Connections button does not reach "Connected to" a machine name, the
  sidebar does not show "No sessions yet", or a row from the web app's sample set shows. The
  preload fails the run on any content security policy violation.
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
}
