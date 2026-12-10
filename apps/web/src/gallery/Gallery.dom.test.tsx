import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { GalleryApp } from "./GalleryApp";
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

/** Finds what each component renders, inside its own section. */
const rendered: Record<string, (section: HTMLElement) => Element[]> = {
  Button: (section) => within(section).getAllByRole("button", { name: "Commit" }),
  "Icon button": (section) => within(section).getAllByRole("button", { name: "Settings" }),
  Input: (section) => within(section).getAllByRole("textbox", { name: "Search" }),
  Select: (section) => within(section).getAllByRole("combobox", { name: "Font" }),
  Checkbox: (section) => within(section).getAllByRole("checkbox"),
  "Radio group": (section) => within(section).getAllByRole("radiogroup"),
  Switch: (section) => within(section).getAllByRole("switch"),
  "Segmented control": (section) =>
    within(within(section).getByRole("group", { name: "Compute device" })).getAllByRole("button"),
  Tabs: (section) => within(section).getAllByRole("tab"),
  Tooltip: (section) => [...section.querySelectorAll("[data-base-ui-tooltip-trigger]")],
  Menu: (section) => [...section.querySelectorAll('button[aria-haspopup="menu"]')],
  Dialog: (section) => [...section.querySelectorAll('button[aria-haspopup="dialog"]')],
  Badge: (section) => within(section).getAllByText("Working"),
  "Key hint": (section) => [...section.querySelectorAll("kbd")],
  "Scroll area": (section) => within(section).getAllByRole("region", { name: "Sessions" }),
};

test("the gallery shows every base component", () => {
  render(<GalleryApp />);
  expect([...componentNames]).toEqual(issueComponents);
  expect(Object.keys(rendered)).toEqual(issueComponents);
  for (const name of issueComponents) {
    const section = screen.getByRole("region", { name });
    expect(rendered[name]!(section).length, `${name} is not rendered`).toBeGreaterThan(0);
  }
});

test("the gallery shows every colour token, type role and radius", () => {
  render(<GalleryApp />);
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
  render(<GalleryApp />);
  const header = screen.getByRole("banner");
  expect(within(header).getByRole("group", { name: "Mode" })).toBeTruthy();
  expect(within(header).getByRole("combobox", { name: "Font" })).toBeTruthy();
  expect(within(header).getByRole("group", { name: "UI scale" })).toBeTruthy();
});
