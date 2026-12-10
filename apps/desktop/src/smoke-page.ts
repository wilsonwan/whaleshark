/*
  The smoke check's side in the page. It runs in the preload's isolated world. It rejects
  when the shell does not render with its window controls and the sample sessions, a bundled
  font does not load, or the canvas does not follow the system colour scheme.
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

/** A session row from the web app's sample set, which the app shows with no server. */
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
}
