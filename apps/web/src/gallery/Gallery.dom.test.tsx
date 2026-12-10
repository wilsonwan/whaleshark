import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { App } from "../App";
import { componentNames } from "./Specimens";
import { colourTokenGroups } from "./tokens";

const issueComponents = [
  "Button",
  "Icon button",
  "Input",
  "Select",
  "Checkbox",
  "Radio group",
  "Switch",
  "Segmented control",
  "Tabs",
  "Tooltip",
  "Menu",
  "Dialog",
  "Badge",
  "Key hint",
  "Scroll area",
];

test("the gallery shows every base component", () => {
  render(<App />);
  expect([...componentNames]).toEqual(issueComponents);
  for (const name of issueComponents) {
    const section = screen.getByRole("region", { name });
    expect(within(section).getAllByText(/./).length).toBeGreaterThan(1);
  }
});

test("the gallery shows every colour token, type role and radius", () => {
  render(<App />);
  const tokens = colourTokenGroups.flatMap(({ tokens }) => tokens.map(([name]) => name));
  expect(tokens).toHaveLength(40);
  for (const token of tokens) expect(screen.getByText(token)).toBeTruthy();
  const typeRoles = screen.getByRole("region", { name: "Type roles" });
  for (const role of ["Title", "Prose", "UI", "Small", "Code", "Meta", "Micro"]) {
    expect(within(typeRoles).getByText(role)).toBeTruthy();
  }
  for (const radius of ["--radius-sm", "--radius-md", "--radius-lg", "--radius-full"]) {
    expect(screen.getByText(radius)).toBeTruthy();
  }
});

test("the gallery has controls for the mode, font preset and UI scale", () => {
  render(<App />);
  const header = screen.getByRole("banner");
  expect(within(header).getByRole("group", { name: "Mode" })).toBeTruthy();
  expect(within(header).getByRole("combobox", { name: "Font" })).toBeTruthy();
  expect(within(header).getByRole("group", { name: "UI scale" })).toBeTruthy();
});
