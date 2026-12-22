import type { VisualStyle } from "@whaleshark/protocol";
import { getAppearance, subscribeAppearance } from "../theme/appearance";
import { showsDark, subscribeSystem, systemDark } from "../theme/scheme";
import type { DesktopPages } from "./desktop";
import { facesOf } from "./fonts";

/** Where each colour of a page comes from in the app's theme. */
export const colourTokens: Record<keyof VisualStyle["colours"], string> = {
  "--bg": "--bg-canvas",
  "--surface": "--bg-surface",
  "--text": "--text-primary",
  "--muted": "--text-muted",
  "--line": "--border-subtle",
  "--accent": "--accent",
  "--on-accent": "--accent-fg",
  "--accent-soft": "--accent-soft",
  "--good": "--status-done",
  "--warning": "--highlight-icon",
  "--bad": "--status-error",
  "--chart-1": "--chart-1",
  "--chart-2": "--chart-2",
  "--chart-3": "--chart-3",
  "--chart-4": "--chart-4",
  "--chart-5": "--chart-5",
  "--chart-6": "--chart-6",
};

/** Reads what the app shows right now. The browser works out every colour, whatever its form. */
function readStyle(): Omit<VisualStyle, "faces"> {
  const probe = document.createElement("div");
  probe.className = "hidden rounded-lg text-prose";
  document.body.append(probe);
  try {
    const computed = getComputedStyle(probe);
    const root = getComputedStyle(document.documentElement);
    const colours = Object.fromEntries(
      Object.entries(colourTokens).map(([name, token]) => {
        probe.style.color = `var(${token})`;
        return [name, computed.color];
      }),
    ) as VisualStyle["colours"];
    const textSize = Number.parseFloat(computed.fontSize);
    return {
      scheme: showsDark(getAppearance().mode, systemDark()) ? "dark" : "light",
      colours,
      font: root.getPropertyValue("--font-sans").trim(),
      mono: root.getPropertyValue("--font-mono").trim(),
      radius: Number.parseFloat(computed.borderTopLeftRadius),
      textSize,
      lineHeight: Number.parseFloat(computed.lineHeight) / textSize,
    };
  } finally {
    probe.remove();
  }
}

/** Keeps every page in the app's look, from the start and as it changes. */
export function sendStyle(desktop: DesktopPages) {
  let latest = 0;
  let faces: VisualStyle["faces"] = [];
  const send = () => {
    const turn = ++latest;
    const style = readStyle();
    desktop.style({ ...style, faces });
    void Promise.all([facesOf(style.font), facesOf(style.mono)]).then(
      (found) => {
        const next = found.flat();
        if (turn !== latest || JSON.stringify(next) === JSON.stringify(faces)) return;
        faces = next;
        desktop.style({ ...style, faces });
      },
      () => {},
    );
  };
  send();
  const stops = [subscribeAppearance(send), subscribeSystem(send)];
  return () => {
    latest = Number.NaN;
    for (const stop of stops) stop();
  };
}
