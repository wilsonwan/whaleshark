import type { VisualStyle } from "@whaleshark/protocol";
import {
  getAppearance,
  subscribeAppearance,
  showsDark,
  subscribeSystem,
  systemDark,
} from "../theme";
import type { DesktopPages } from "./desktop";
import { facesOf } from "./fonts";

/** Where each colour of a page comes from in the app's theme. */
export const colourTokens: Record<keyof VisualStyle["colours"], string> = {
  "--bg": "--bg-sheet",
  "--surface": "--bg-fill",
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

/** Reads the app's own style. The browser works out every colour, whatever its form. */
function readStyle(scheme: VisualStyle["scheme"]): Omit<VisualStyle, "faces"> {
  const probe = document.createElement("div");
  probe.className = "hidden rounded-row text-prose";
  probe.style.colorScheme = scheme;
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
      scheme,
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
    const dark = showsDark(getAppearance().mode, systemDark());
    const style = readStyle(dark ? "dark" : "light");
    const other = readStyle(dark ? "light" : "dark");
    desktop.style({ ...style, faces }, other);
    void Promise.all([facesOf(style.font), facesOf(style.mono)]).then(
      (found) => {
        const next = found.flat();
        if (turn !== latest || JSON.stringify(next) === JSON.stringify(faces)) return;
        faces = next;
        desktop.style({ ...style, faces }, other);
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
