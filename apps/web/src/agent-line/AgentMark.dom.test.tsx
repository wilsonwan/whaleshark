import { render } from "@testing-library/react";
import { agentColours } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { SourceProvider } from "../sessions";
import { createMockSource, sampleSettings } from "../sessions/mock";
import { chosen, derive } from "../theme";
import { luminance, markColour } from "../theme/colours";
import css from "../theme/tokens.css?raw";
import { AgentMark } from "./AgentMark";

const marks = (agentDetails: typeof sampleSettings.agentDetails) => {
  const settings = { ...sampleSettings, agentDetails };
  const source = createMockSource({ projects: [], sessions: [], settings });
  const { container } = render(
    <SourceProvider source={source}>
      {["claudecode", "codex", "pebble"].map((agent) => (
        <AgentMark key={agent} agent={agent} />
      ))}
    </SourceProvider>,
  );
  return [...container.children].map((mark) => ({
    kind: mark.tagName.toLowerCase(),
    colour: (mark as HTMLElement).style.color,
  }));
};

test("a mark is a plain shape in the colour the person chose, and as usual without one", () => {
  expect(marks({})).toEqual([
    { kind: "img", colour: "" },
    { kind: "span", colour: "" },
    { kind: "svg", colour: "" },
  ]);
  const colour = "#7757dc";
  const own = { colour };
  const drawn = document.createElement("i");
  drawn.style.color = markColour(colour, { light: "Original", dark: "Original", own: new Map() });
  expect(drawn.style.color).not.toBe("");
  expect(marks({ claudecode: own, codex: own, pebble: own })).toEqual([
    { kind: "span", colour: drawn.style.color },
    { kind: "span", colour: drawn.style.color },
    { kind: "svg", colour: drawn.style.color },
  ]);
});

const grounds = [
  "window",
  "sheet",
  "float",
  "window-hover",
  "window-chosen",
  "fill",
  "fill-strong",
];
const yellow = {
  name: "Loud",
  scheme: "light" as const,
  background: "#f4e04d",
  surface: "#ffe95c",
  text: "#201a00",
  accent: "#7a1fa2",
  border: "#c9b52c",
};

test.each([
  ["Original", "Original"],
  ["Paper", "Black"],
  ["Mist", "Midnight"],
  ["Meadow", "Ember"],
  ["own", "Original"],
])("every colour stands out from its ground in %s and %s", (light, dark) => {
  const themes = { light, dark, own: new Map([["own", yellow]]) };
  const values = [...agentColours.map(({ value }) => value), "#000000", "#ffffff"];
  for (const [index, scheme] of (["light", "dark"] as const).entries()) {
    const theme = chosen(themes, scheme);
    const { tokens } = derive(theme);
    const original = (token: string) =>
      new RegExp(`${token}: light-dark\\((#\\w+), (#\\w+)\\)`).exec(css)![index + 1]!;
    for (const value of values) {
      const drawn = /light-dark\((#\w+), (#\w+)\)/.exec(markColour(value, themes))![index + 1]!;
      for (const ground of grounds) {
        const token = `--bg-${ground}`;
        const under = theme.name === "Original" ? original(token) : tokens[token]!;
        const [a, b] = [luminance(drawn), luminance(under)].sort((x, y) => y - x);
        expect((a! + 0.05) / (b! + 0.05), `${value} on ${token}`).toBeGreaterThanOrEqual(3);
      }
    }
  }
});

test("a colour that stands out already is drawn as it was chosen", () => {
  const themes = { light: "Original", dark: "Original", own: new Map() };
  expect(markColour("#000000", themes)).toMatch(/^light-dark\(#000000, /);
  expect(markColour("#ffffff", themes)).toMatch(/, #ffffff\)$/);
});
