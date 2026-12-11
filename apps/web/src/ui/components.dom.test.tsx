import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { Settings } from "lucide-react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { Badge } from "./Badge";
import { Button } from "./Button";
import { Checkbox } from "./Checkbox";
import { Dialog, DialogClose } from "./Dialog";
import { IconButton } from "./IconButton";
import { Input } from "./Input";
import { KeyHint } from "./KeyHint";
import { Menu, MenuCheckboxItem, MenuItem, MenuSeparator } from "./Menu";
import { RadioGroup } from "./RadioGroup";
import { ScrollArea } from "./ScrollArea";
import { SegmentedControl } from "./SegmentedControl";
import { Select } from "./Select";
import { Switch } from "./Switch";
import { Tabs } from "./Tabs";
import { TooltipProvider } from "./Tooltip";

function setup(ui: React.ReactElement) {
  const user = userEvent.setup();
  render(<TooltipProvider>{ui}</TooltipProvider>);
  return user;
}

describe("Menu", () => {
  test("opens from the keyboard, moves with the arrow keys and picks an item", async () => {
    const rename = vi.fn();
    const archive = vi.fn();
    const user = setup(
      <Menu trigger={<Button>Session</Button>}>
        <MenuItem onClick={rename} hint="F2">
          Rename
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={archive}>Archive</MenuItem>
      </Menu>,
    );
    const trigger = screen.getByRole("button", { name: "Session" });
    trigger.focus();
    await user.keyboard("{Enter}");
    const menu = await screen.findByRole("menu");
    expect(menu).toBeTruthy();
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: /Rename/ })),
    );
    await user.keyboard("{ArrowDown}");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Archive" })),
    );
    await user.keyboard("{Enter}");
    expect(archive).toHaveBeenCalledOnce();
    expect(rename).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(trigger));
  });

  test("closes on Escape and returns focus to the trigger", async () => {
    const user = setup(
      <Menu trigger={<Button>Session</Button>}>
        <MenuItem>Rename</MenuItem>
        <MenuCheckboxItem defaultChecked>Subagents</MenuCheckboxItem>
      </Menu>,
    );
    const trigger = screen.getByRole("button", { name: "Session" });
    await user.click(trigger);
    expect(await screen.findByRole("menuitemcheckbox", { name: "Subagents" })).toHaveProperty(
      "ariaChecked",
      "true",
    );
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});

describe("Click outside", () => {
  // Base UI returns focus after an outside press only where focus() reads its preventScroll
  // option, as browsers do. jsdom ignores the option, so these tests make focus() read it.
  beforeEach(() => {
    const focus = Object.getOwnPropertyDescriptor(HTMLElement.prototype, "focus")?.value as (
      this: HTMLElement,
      options?: FocusOptions,
    ) => void;
    vi.spyOn(HTMLElement.prototype, "focus").mockImplementation(function (
      this: HTMLElement,
      options?: FocusOptions,
    ) {
      focus.call(this, { preventScroll: options?.preventScroll });
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  test("closes a menu and returns focus to its trigger", async () => {
    const user = setup(
      <>
        <p>Outside</p>
        <Menu trigger={<Button>Session</Button>}>
          <MenuItem>Rename</MenuItem>
        </Menu>
      </>,
    );
    const trigger = screen.getByRole("button", { name: "Session" });
    await user.click(trigger);
    await screen.findByRole("menu");
    await user.click(document.body);
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  test("closes a dialog and returns focus to its trigger", async () => {
    const user = setup(<Dialog trigger={<Button>Open dialog</Button>} title="General" />);
    const trigger = screen.getByRole("button", { name: "Open dialog" });
    await user.click(trigger);
    await screen.findByRole("dialog");
    const backdrop = document.querySelector<HTMLElement>(".bg-backdrop");
    if (!backdrop) throw new Error("No backdrop");
    await user.click(backdrop);
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});

describe("Dialog", () => {
  test("moves focus inside, closes on Escape and returns focus", async () => {
    const user = setup(
      <Dialog trigger={<Button>Open dialog</Button>} title="General">
        <Input aria-label="Name" />
      </Dialog>,
    );
    const trigger = screen.getByRole("button", { name: "Open dialog" });
    await user.click(trigger);
    const dialog = await screen.findByRole("dialog");
    expect(screen.getByText("General")).toBeTruthy();
    await waitFor(() => expect(dialog.contains(document.activeElement)).toBe(true));
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  test("closes from a footer action", async () => {
    const user = setup(
      <Dialog
        trigger={<Button>Open dialog</Button>}
        title="General"
        footer={
          <DialogClose>
            <Button variant="primary">Save</Button>
          </DialogClose>
        }
      />,
    );
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    await user.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("closes from its close button", async () => {
    const user = setup(<Dialog trigger={<Button>Open dialog</Button>} title="General" />);
    await user.click(screen.getByRole("button", { name: "Open dialog" }));
    await user.click(await screen.findByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });
});

describe("Select", () => {
  test("picks a value", async () => {
    const onValueChange = vi.fn();
    const user = setup(
      <Select
        aria-label="Font"
        items={[
          { value: "geist", label: "Geist" },
          { value: "inter", label: "Inter and JetBrains Mono" },
        ]}
        defaultValue="geist"
        onValueChange={onValueChange}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Font" });
    expect(trigger.textContent).toContain("Geist");
    await user.click(trigger);
    await user.click(await screen.findByRole("option", { name: "Inter and JetBrains Mono" }));
    expect(onValueChange).toHaveBeenCalledWith("inter");
    await waitFor(() => expect(trigger.textContent).toContain("Inter and JetBrains Mono"));
  });

  test("makes a hidden character in a label or a detail visible, in the trigger and the list", async () => {
    const user = setup(
      <Select
        aria-label="Font"
        items={[
          { value: "odd", label: "a\u202eb", detail: "c\u200bd" },
          { value: "plain", label: "Plain" },
        ]}
        defaultValue="odd"
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Font" });
    expect(trigger.querySelector("[data-hidden-character='U+202E']")).not.toBeNull();
    await user.click(trigger);
    const option = (await screen.findAllByRole("option"))[0]!;
    expect(option.querySelector("[data-hidden-character='U+202E']")).not.toBeNull();
    expect(option.querySelector("[data-hidden-character='U+200B']")).not.toBeNull();
  });

  test("shows a notice below the options in the open list, reachable with Tab", async () => {
    const user = setup(
      <Select
        aria-label="Font"
        items={[{ value: "geist", label: "Geist" }]}
        defaultValue="geist"
        notice={<button type="button">Try again</button>}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Font" });
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
    await user.click(trigger);
    const notice = await screen.findByRole("button", { name: "Try again" });
    const option = await screen.findByRole("option", { name: "Geist" });
    expect(option.compareDocumentPosition(notice) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(option));
    await user.tab();
    expect(document.activeElement).toBe(notice);
  });

  test("draws an icon in the trigger, and an option's detail is part of its accessible name", async () => {
    const user = setup(
      <Select
        aria-label="Font"
        icon={<svg data-testid="icon" />}
        items={[
          { value: "geist", label: "Geist" },
          { value: "inter", label: "Inter", disabled: true, detail: "Not installed" },
        ]}
        defaultValue="geist"
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Font" });
    expect(within(trigger).getByTestId("icon")).toBeTruthy();
    await user.click(trigger);
    const option = await screen.findByRole("option", { name: "Inter Not installed" });
    expect(option.getAttribute("aria-disabled")).toBe("true");
    expect(screen.getByRole("option", { name: "Geist" })).toBeTruthy();
  });

  test("shows its placeholder while no value is chosen", () => {
    setup(
      <Select aria-label="Font" items={[{ value: "geist", label: "Geist" }]} placeholder="None" />,
    );
    expect(screen.getByRole("combobox", { name: "Font" }).textContent).toContain("None");
  });

  test("closes on Escape and returns focus", async () => {
    const user = setup(
      <Select
        aria-label="Font"
        items={[{ value: "geist", label: "Geist" }]}
        defaultValue="geist"
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Font" });
    await user.click(trigger);
    await screen.findByRole("listbox");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});

// Read from disk: the test runner does not load CSS imports.
const stylesheet = readFileSync(join(import.meta.dirname, "..", "style.css"), "utf8");

/** Tailwind's colour names, each with the design token it draws, from the theme in style.css. */
const themeColours = new Map(
  [...stylesheet.matchAll(/--color-([\w-]+):\s*var\((--[\w-]+)\)/g)].map(([, name, token]) => [
    name!,
    token!,
  ]),
);

/** The token an element is filled with in its current state, read from its background classes. */
function fillToken(element: Element) {
  const state = element.hasAttribute("data-checked") ? "data-checked:" : "";
  const classes = [...element.classList].filter((name) => name.startsWith(`${state}bg-`));
  expect(classes, `fill classes for state "${state || "base"}"`).toHaveLength(1);
  return themeColours.get(classes[0]!.slice(`${state}bg-`.length));
}

describe("Checkbox, switch and radio group", () => {
  test("a checkbox changes with Space", async () => {
    const user = setup(<Checkbox label="Stage all" />);
    const checkbox = screen.getByRole("checkbox", { name: "Stage all" });
    await user.tab();
    expect(document.activeElement).toBe(checkbox);
    await user.keyboard(" ");
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
  });

  test("a switch changes with Space", async () => {
    const user = setup(<Switch label="Automatic sweep" />);
    const control = screen.getByRole("switch", { name: "Automatic sweep" });
    await user.tab();
    expect(document.activeElement).toBe(control);
    await user.keyboard(" ");
    expect(control.getAttribute("aria-checked")).toBe("true");
  });

  test("a switch's thumb is muted text when off and accent foreground when on", async () => {
    const user = setup(<Switch label="Automatic sweep" />);
    const control = screen.getByRole("switch", { name: "Automatic sweep" });
    const thumb = control.querySelector("[data-thumb]")!;
    expect(thumb.hasAttribute("data-unchecked")).toBe(true);
    expect(fillToken(thumb)).toBe("--text-muted");
    await user.click(control);
    expect(thumb.hasAttribute("data-checked")).toBe(true);
    expect(fillToken(thumb)).toBe("--accent-fg");
    await user.click(control);
    expect(thumb.hasAttribute("data-unchecked")).toBe(true);
    expect(fillToken(thumb)).toBe("--text-muted");
  });

  test("a radio group changes with the arrow keys", async () => {
    const onValueChange = vi.fn();
    const user = setup(
      <RadioGroup
        aria-label="Shortcut mode"
        defaultValue="auto"
        onValueChange={onValueChange}
        options={[
          { value: "auto", label: "Auto" },
          { value: "toggle", label: "Toggle" },
        ]}
      />,
    );
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Auto" }));
    await user.keyboard("{ArrowDown}");
    const toggle = screen.getByRole("radio", { name: "Toggle" });
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(onValueChange).toHaveBeenCalledWith("toggle");
  });
});

describe("Tabs and segmented control", () => {
  test("tabs move with the arrow keys", async () => {
    const user = setup(
      <Tabs
        aria-label="Panes"
        tabs={[
          { value: "changes", label: "Changes", panel: "Changed files" },
          { value: "terminal", label: "Terminal", panel: "Terminal output" },
        ]}
      />,
    );
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Changes" }));
    await user.keyboard("{ArrowRight}");
    const terminal = screen.getByRole("tab", { name: "Terminal" });
    expect(document.activeElement).toBe(terminal);
    await user.keyboard("{Enter}");
    expect(terminal.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").textContent).toBe("Terminal output");
  });

  test("the segmented control moves with the arrow keys and keeps one value", async () => {
    const onValueChange = vi.fn();
    const user = setup(
      <SegmentedControl
        aria-label="Device"
        defaultValue="auto"
        onValueChange={onValueChange}
        options={[
          { value: "auto", label: "Auto" },
          { value: "gpu", label: "GPU" },
        ]}
      />,
    );
    const auto = screen.getByRole("button", { name: "Auto" });
    const gpu = screen.getByRole("button", { name: "GPU" });
    await user.tab();
    expect(document.activeElement).toBe(auto);
    await user.keyboard("{ArrowRight}");
    expect(document.activeElement).toBe(gpu);
    await user.keyboard(" ");
    expect(onValueChange).toHaveBeenCalledWith("gpu");
    expect(gpu.getAttribute("aria-pressed")).toBe("true");
    expect(auto.getAttribute("aria-pressed")).toBe("false");
    await user.keyboard(" ");
    expect(gpu.getAttribute("aria-pressed")).toBe("true");
  });
});

describe("Icon button and tooltip", () => {
  test("shows its tooltip text in place of the label, and keeps the label as its name", async () => {
    const user = setup(
      <IconButton label="Edit" tooltip="Empty the field first" icon={<Settings />} />,
    );
    await user.hover(screen.getByRole("button", { name: "Edit" }));
    expect(await screen.findByText("Empty the field first")).toBeTruthy();
  });

  test("a tooltip shows the icon button's label on focus", async () => {
    const user = setup(<IconButton label="Open settings" icon={<Settings />} />);
    const button = screen.getByRole("button", { name: "Open settings" });
    await user.tab();
    expect(document.activeElement).toBe(button);
    expect(await screen.findByText("Open settings")).toBeTruthy();
  });

  test("a pressable icon button toggles", async () => {
    const user = setup(<IconButton label="Sidebar" icon={<Settings />} defaultPressed={false} />);
    const button = screen.getByRole("button", { name: "Sidebar" });
    await user.click(button);
    expect(button.getAttribute("aria-pressed")).toBe("true");
  });

  test("an icon button cannot be created without a label", () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(() => render(<IconButton label=" " icon={<Settings />} />)).toThrow(/label/);
  });
});

describe("Disabled controls", () => {
  test("ignore clicks and the keyboard", async () => {
    const onClick = vi.fn();
    const onCheckedChange = vi.fn();
    const onValueChange = vi.fn();
    const user = setup(
      <>
        <Button disabled onClick={onClick}>
          Commit
        </Button>
        <Checkbox label="Stage all" disabled onCheckedChange={onCheckedChange} />
        <Switch label="Sweep" disabled onCheckedChange={onCheckedChange} />
        <SegmentedControl
          aria-label="Device"
          disabled
          defaultValue="auto"
          onValueChange={onValueChange}
          options={[
            { value: "auto", label: "Auto" },
            { value: "gpu", label: "GPU" },
          ]}
        />
        <Select
          aria-label="Font"
          disabled
          items={[{ value: "geist", label: "Geist" }]}
          onValueChange={onValueChange}
        />
      </>,
    );
    await user.click(screen.getByRole("button", { name: "Commit" }));
    await user.click(screen.getByRole("checkbox", { name: "Stage all" }));
    await user.click(screen.getByRole("switch", { name: "Sweep" }));
    await user.click(screen.getByRole("button", { name: "GPU" }));
    await user.click(screen.getByRole("combobox", { name: "Font" }));
    await user.tab();
    await user.keyboard(" {Enter}");
    expect(onClick).not.toHaveBeenCalled();
    expect(onCheckedChange).not.toHaveBeenCalled();
    expect(onValueChange).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(screen.getByRole("checkbox", { name: "Stage all" }).getAttribute("aria-checked")).toBe(
      "false",
    );
  });
});

describe("Segmented control dimming", () => {
  const options = [
    { value: "auto", label: "Auto" },
    { value: "gpu", label: "GPU", disabled: true },
  ];
  const dims = (element: Element) => element.className.includes("data-disabled:opacity-45");

  test("a disabled group is dimmed once, as a whole", () => {
    render(<SegmentedControl aria-label="Device" disabled options={options} />);
    expect(dims(screen.getByRole("group", { name: "Device" }))).toBe(true);
    for (const segment of screen.getAllByRole("button")) expect(dims(segment)).toBe(false);
  });

  test("a disabled segment in an enabled group is dimmed on its own", () => {
    render(<SegmentedControl aria-label="Device" options={options} />);
    expect(dims(screen.getByRole("button", { name: "GPU" }))).toBe(true);
  });
});

describe("Scroll area", () => {
  test("a labelled scroll area is a named region", () => {
    render(<ScrollArea aria-label="Sessions">Rows</ScrollArea>);
    expect(screen.getByRole("region", { name: "Sessions" }).textContent).toBe("Rows");
  });

  test("an unlabelled scroll area has no role or name", () => {
    render(<ScrollArea>Rows</ScrollArea>);
    expect(screen.queryByRole("region")).toBeNull();
    expect(document.querySelector("[aria-label]")).toBeNull();
  });
});

describe("Display components", () => {
  test("a badge and a key hint render their text", () => {
    render(
      <>
        <Badge variant="approval">Appr</Badge>
        <KeyHint>Ctrl+K</KeyHint>
      </>,
    );
    expect(screen.getByText("Appr")).toBeTruthy();
    expect(screen.getByText("Ctrl+K").closest("kbd")).toBeTruthy();
  });
});
