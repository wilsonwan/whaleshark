/*
  The smoke check's side in the page. It runs in the preload's isolated world. It rejects
  when the gallery does not render, a bundled font does not load, or the canvas does not
  follow the system colour scheme.
*/

export interface SmokeChannel {
  /** Asks the main process to switch the system colour scheme. */
  setColorScheme(scheme: "light" | "dark"): Promise<void>;
}

/** The canvas colour the gallery must show in each system scheme. */
export const expectedCanvas = {
  light: "rgb(255, 255, 255)",
  dark: "rgb(16, 18, 22)",
} as const;

export const bundledFonts = ["Geist Variable", "Geist Mono Variable"] as const;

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

export async function checkGallery(channel: SmokeChannel) {
  await until(
    () =>
      document.querySelector("h1")?.textContent === "Whaleshark" &&
      document.querySelector("main#gallery [aria-labelledby=component-scroll-area]") !== null,
    "the gallery to render",
  );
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
