import { render } from "@testing-library/react";
import { agentColours } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { SourceProvider, type SessionSource, type SourceMachine } from "../sessions";
import { createMockSource, sampleSettings } from "../test/app";
import { chosen, derive, luminance, markColour } from "../theme";
import css from "../theme/tokens.css?raw";
import { AgentMark } from "./AgentMark";

const themes = { light: "Original", dark: "Original", own: new Map() };

/** A colour as a mark takes it, in the words of the DOM. */
function drawn(colour: string) {
  const probe = document.createElement("i");
  probe.style.color = markColour(colour, themes);
  expect(probe.style.color).not.toBe("");
  return probe.style.color;
}

const sourceWith = (agentDetails: typeof sampleSettings.agentDetails) =>
  createMockSource({
    projects: [],
    sessions: [],
    settings: { ...sampleSettings, agentDetails },
  });

const marks = (source: SessionSource) => {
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
  expect(marks(sourceWith({}))).toEqual([
    { kind: "img", colour: "" },
    { kind: "span", colour: "" },
    { kind: "svg", colour: "" },
  ]);
  const colour = "#7757dc";
  const own = { colour };
  expect(marks(sourceWith({ claudecode: own, codex: own, pebble: own }))).toEqual([
    { kind: "span", colour: drawn(colour) },
    { kind: "span", colour: drawn(colour) },
    { kind: "svg", colour: drawn(colour) },
  ]);
});

const [red, blue, green] = ["#d14343", "#3a6fe0", "#2e9457"];

test.each([
  { rule: "the computer in use", here: red, isHereOn: true, there: blue, expected: red },
  { rule: "a connected one", here: red, isHereOn: false, there: blue, expected: blue },
  { rule: "the one in use", here: red, isHereOn: false, there: undefined, expected: red },
  { rule: "one that is away", here: undefined, isHereOn: true, there: undefined, expected: green },
])("a mark takes the colour of $rule: $expected", ({ here, isHereOn, there, expected }) => {
  const row = (id: string, colour: string | undefined, isOn: boolean): SourceMachine => ({
    id,
    name: id,
    kind: "ssh",
    active: true,
    connection: isOn
      ? { source: "sample" }
      : {
          source: "server",
          state: { state: "connecting", socket: id, machine: id },
          live: false,
          tooOld: false,
          machine: null,
        },
    settings: { ...sampleSettings, agentDetails: colour ? { pebble: { colour } } : undefined },
    archivedCount: null,
  });
  const machines = [
    row("away", green, false),
    row("here", here, isHereOn),
    row("there", there, true),
  ];
  const source = sourceWith({});
  const state = { ...source.getState()!, machines, settings: machines[1]!.settings };
  expect(marks({ ...source, getState: () => state }).at(-1)?.colour).toBe(drawn(expected));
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
  expect(markColour("#000000", themes)).toMatch(/^light-dark\(#000000, /);
  expect(markColour("#ffffff", themes)).toMatch(/, #ffffff\)$/);
});
