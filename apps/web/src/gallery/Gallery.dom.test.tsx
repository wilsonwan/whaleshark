import { render, screen, within } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { GalleryApp } from "./GalleryApp";
import { componentNames } from "./Specimens";
import { colourTokenGroups } from "./tokens";

const issueComponents = [
  "Button",
  "Icon button",
  "Input",
  "Field with suggestions",
  "Select",
  "Search select",
  "Checkbox",
  "Radio group",
  "Switch",
  "Segmented control",
  "Stepper",
  "Tabs",
  "Tooltip",
  "Menu",
  "Popover",
  "Dialog",
  "Badge",
  "Key hint",
  "Scroll area",
  "Row",
  "Section heading",
  "Card that needs the owner",
  "List with details",
  "Item with a column of details",
];

const rendered: Record<string, (section: HTMLElement) => Element[]> = {
  Button: (section) => within(section).getAllByRole("button", { name: "Commit" }),
  "Icon button": (section) => within(section).getAllByRole("button", { name: "Settings" }),
  Input: (section) => within(section).getAllByRole("textbox", { name: "Search" }),
  "Field with suggestions": (section) =>
    within(section).getAllByRole("combobox", { name: "Sample labels" }),
  Select: (section) => within(section).getAllByRole("combobox", { name: "Font" }),
  "Search select": (section) => within(section).getAllByRole("combobox", { name: "Search fonts" }),
  Checkbox: (section) => within(section).getAllByRole("checkbox"),
  "Radio group": (section) => within(section).getAllByRole("radiogroup"),
  Switch: (section) => within(section).getAllByRole("switch"),
  "Segmented control": (section) =>
    within(within(section).getByRole("group", { name: "Compute device" })).getAllByRole("button"),
  Stepper: (section) => within(section).getAllByRole("group", { name: "Sample size" }),
  Tabs: (section) => within(section).getAllByRole("tab"),
  Tooltip: (section) => [...section.querySelectorAll("[data-base-ui-tooltip-trigger]")],
  Menu: (section) => [...section.querySelectorAll('button[aria-haspopup="menu"]')],
  Popover: (section) => within(section).getAllByRole("button", { name: "Open popover" }),
  Dialog: (section) => [...section.querySelectorAll('button[aria-haspopup="dialog"]')],
  Badge: (section) => within(section).getAllByText("Working"),
  "Key hint": (section) => [...section.querySelectorAll("kbd")],
  "Scroll area": (section) => within(section).getAllByRole("region", { name: "Sessions" }),
  Row: (section) => within(section).getAllByRole("button", { current: true }),
  "Section heading": (section) => within(section).getAllByRole("heading", { name: "Yours" }),
  "Card that needs the owner": (section) =>
    within(section).getAllByRole("region", { name: "Run this command?" }),
  "List with details": (section) =>
    within(section).getAllByRole("list", { name: "Sample sessions" }),
  "Item with a column of details": (section) =>
    within(section).getAllByRole("complementary", { name: "Details" }),
};

test("the gallery shows every base component, colour token, type role and radius, with controls for the mode, font preset and UI scale", () => {
  render(<GalleryApp />);
  expect([...componentNames]).toEqual(issueComponents);
  expect(Object.keys(rendered)).toEqual(issueComponents);
  for (const name of issueComponents) {
    const section = screen.getByRole("region", { name });
    expect(rendered[name]!(section).length, `${name} is not rendered`).toBeGreaterThan(0);
  }
  const tokens = colourTokenGroups.flatMap(({ tokens }) => tokens.map(([name]) => name));
  expect(tokens).toHaveLength(42);
  for (const token of tokens) expect(screen.getByText(token)).toBeTruthy();
  const typeRoles = screen.getByRole("region", { name: "Type roles" });
  for (const role of ["Title", "Prose", "UI", "Small", "Code", "Meta", "Micro"]) {
    expect(within(typeRoles).getByText(role)).toBeTruthy();
  }
  for (const radius of [
    "--radius-mark",
    "--radius-row",
    "--radius-card",
    "--radius-sheet",
    "--radius-dialog",
    "--radius-full",
  ]) {
    expect(screen.getByText(radius)).toBeTruthy();
  }
  const header = screen.getByRole("banner");
  expect(within(header).getByRole("group", { name: "Mode" })).toBeTruthy();
  expect(within(header).getByRole("combobox", { name: "Font" })).toBeTruthy();
  expect(within(header).getByRole("group", { name: "UI scale" })).toBeTruthy();
});
