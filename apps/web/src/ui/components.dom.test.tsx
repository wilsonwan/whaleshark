import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Settings } from "lucide-react";
import { useRef, useState } from "react";
import { describe, expect, test, vi } from "vite-plus/test";
import { Button } from "./Button";
import { Checkbox } from "./Checkbox";
import { Dialog, DialogClose } from "./Dialog";
import { IconButton } from "./IconButton";
import { Input } from "./Input";
import { Menu, MenuCheckboxItem, MenuItem, MenuSeparator, MenuSubmenu } from "./Menu";
import { NeedsYouCard } from "./NeedsYouCard";
import { RadioGroup } from "./RadioGroup";
import { Row } from "./Row";
import { ScrollArea } from "./ScrollArea";
import { SegmentedControl } from "./SegmentedControl";
import { Select as SearchSelect } from "./SearchSelect";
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
  test("opens from the keyboard, moves with the arrow keys, picks an item and closes on Escape", async () => {
    const rename = vi.fn();
    const archive = vi.fn();
    const user = setup(
      <Menu trigger={<Button>Session</Button>}>
        <MenuItem onClick={rename} hint="F2">
          Rename
        </MenuItem>
        <MenuSeparator />
        <MenuItem onClick={archive}>Archive</MenuItem>
        <MenuCheckboxItem defaultChecked>Subagents</MenuCheckboxItem>
      </Menu>,
    );
    const trigger = screen.getByRole("button", { name: "Session" });
    trigger.focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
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

describe("Letters of a menu", () => {
  function letters() {
    const run = vi.fn<(name: string) => void>();
    const item = (name: string, props: object = {}) => (
      <MenuItem {...props} onClick={() => run(name)}>
        {name}
      </MenuItem>
    );
    const user = setup(
      <Menu trigger={<Button>Garden</Button>}>
        {item("Water", { letter: "W" })}
        {item("Plant", { letter: "P", disabled: true })}
        {item("Paint the fence")}
        <MenuSubmenu label="More">
          {item("Weed")}
          {item("Rake")}
        </MenuSubmenu>
      </Menu>,
    );
    const open = async () => {
      await user.click(screen.getByRole("button", { name: "Garden" }));
      const menu = await screen.findByRole("menu");
      await waitFor(() => expect(document.activeElement).toBe(menu));
    };
    return { user, run, open };
  }

  test("a letter presses its item and closes the menu", async () => {
    const { user, run, open } = letters();
    await open();
    const water = screen.getByRole("menuitem", { name: "Water" });
    expect(water.getAttribute("aria-keyshortcuts")).toBe("W");
    await user.keyboard("w");
    expect(run).toHaveBeenCalledExactlyOnceWith("Water");
    await waitFor(() => expect(screen.queryByRole("menu")).toBeNull());
  });

  test("a letter of an item that is off, or of none, does nothing, and neither does one with Ctrl", async () => {
    const { user, run, open } = letters();
    await open();
    await user.keyboard("{ArrowDown}");
    const water = screen.getByRole("menuitem", { name: "Water" });
    await waitFor(() => expect(document.activeElement).toBe(water));
    await user.keyboard("p");
    await user.keyboard("x");
    await user.keyboard("{Control>}w{/Control}{Alt>}w{/Alt}");
    expect(run).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(water);
  });

  test("in an open submenu a letter moves to a label, as in every other menu", async () => {
    const { user, run, open } = letters();
    await open();
    await user.keyboard("{End}{ArrowRight}");
    const weed = await screen.findByRole("menuitem", { name: "Weed" });
    await waitFor(() => expect(document.activeElement).toBe(weed));
    await user.keyboard("r");
    await waitFor(() =>
      expect(document.activeElement).toBe(screen.getByRole("menuitem", { name: "Rake" })),
    );
    await user.keyboard("w");
    expect(run).not.toHaveBeenCalled();
  });
});

describe("Focus that comes back to an icon button", () => {
  const moreButton = () => screen.getByRole("button", { name: "More" });
  async function noTooltip() {
    await act(async () => {});
    expect(screen.queryByText("More")).toBeNull();
  }

  test("from its menu shows no tooltip, so the next Escape closes the dialog around it", async () => {
    const user = setup(
      <Dialog title="Settings" trigger={<Button>Open</Button>}>
        <Menu trigger={<IconButton label="More" icon={<Settings />} />}>
          <MenuItem>Copy</MenuItem>
        </Menu>
      </Dialog>,
    );
    await user.click(screen.getByRole("button", { name: "Open" }));
    (await screen.findByRole("button", { name: "More" })).focus();
    await user.keyboard("{Enter}");
    await screen.findByRole("menu");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(moreButton()));
    await noTooltip();
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("lets Escape close a dialog that an item of its menu has just opened", async () => {
    function Sample() {
      const [open, setOpen] = useState(false);
      const opener = useRef<HTMLButtonElement>(null);
      return (
        <>
          <Menu trigger={<IconButton ref={opener} label="More" icon={<Settings />} />}>
            <MenuItem onClick={() => setOpen(true)}>Delete</MenuItem>
          </Menu>
          <Dialog title="Delete" open={open} onOpenChange={setOpen} finalFocus={opener}>
            <Button>Delete</Button>
          </Dialog>
        </>
      );
    }
    const user = setup(<Sample />);
    await user.click(moreButton());
    await user.click(await screen.findByRole("menuitem", { name: "Delete" }));
    await screen.findByRole("dialog");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(document.activeElement).toBe(moreButton()));
    expect(screen.queryByRole("dialog")).toBeNull();
    await noTooltip();
  });
});

describe("Dialog", () => {
  test("moves focus inside, closes on Escape, from a footer action and from its close button", async () => {
    const user = setup(
      <Dialog
        trigger={<Button>Open dialog</Button>}
        title="General"
        footer={
          <DialogClose>
            <Button variant="primary">Save</Button>
          </DialogClose>
        }
      >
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
    await user.click(trigger);
    await user.click(await screen.findByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await user.click(trigger);
    await user.click(await screen.findByRole("button", { name: "Close" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  test("starts on closed details, not on a control hidden in them", async () => {
    setup(
      <Dialog open title="General">
        <details>
          <summary>Details</summary>
          <Button>Copy</Button>
        </details>
      </Dialog>,
    );
    await waitFor(() => expect(document.activeElement).toBe(screen.getByText("Details")));
  });
});

describe("Select", () => {
  test("picks a value, names an option with its detail, and closes on Escape returning focus", async () => {
    const onValueChange = vi.fn();
    const user = setup(
      <Select
        aria-label="Font"
        items={[
          { value: "geist", label: "Geist" },
          { value: "inter", label: "Inter and JetBrains Mono" },
          { value: "mono", label: "Mono", disabled: true, detail: "Not installed" },
        ]}
        defaultValue="geist"
        onValueChange={onValueChange}
      />,
    );
    const trigger = screen.getByRole("combobox", { name: "Font" });
    expect(trigger.textContent).toContain("Geist");
    await user.click(trigger);
    const unavailable = await screen.findByRole("option", { name: "Mono Not installed" });
    expect(unavailable.getAttribute("aria-disabled")).toBe("true");
    await user.click(screen.getByRole("option", { name: "Inter and JetBrains Mono" }));
    expect(onValueChange).toHaveBeenCalledWith("inter");
    await waitFor(() => expect(trigger.textContent).toContain("Inter and JetBrains Mono"));
    await user.click(trigger);
    await screen.findByRole("listbox");
    await user.keyboard("{Escape}");
    await waitFor(() => expect(screen.queryByRole("listbox")).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });

  test("makes a hidden character in a label or a detail visible, in the trigger and the list", async () => {
    const user = setup(
      <Select
        aria-label="Font"
        items={[
          { value: "odd", label: "a‮b", detail: "c​d" },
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

  test("the searchable select matches display names and returns the id, keeping unavailable options disabled", async () => {
    const choose = vi.fn();
    const user = setup(
      <SearchSelect
        aria-label="Provider"
        items={Array.from({ length: 12 }, (_, i) => ({
          label: "Provider " + i,
          value: "id-" + i,
          disabled: i === 10,
        }))}
        onValueChange={choose}
      />,
    );
    await user.click(screen.getByRole("combobox", { name: "Provider" }));
    await user.type(await screen.findByPlaceholderText("Search"), "Provider 1");
    expect(screen.getAllByRole("option")).toHaveLength(3);
    expect(screen.getByRole("option", { name: "Provider 10" }).getAttribute("aria-disabled")).toBe(
      "true",
    );
    await user.click(screen.getByRole("option", { name: "Provider 11" }));
    expect(choose).toHaveBeenCalledWith("id-11");
  });
});

describe("Checkbox, switch, radio group, tabs and segmented control", () => {
  test("a checkbox and a switch change with Space, and a radio group with the arrow keys", async () => {
    const onValueChange = vi.fn();
    const user = setup(
      <>
        <Checkbox label="Stage all" />
        <Switch label="Automatic sweep" />
        <RadioGroup
          aria-label="Shortcut mode"
          defaultValue="auto"
          onValueChange={onValueChange}
          options={[
            { value: "auto", label: "Auto" },
            { value: "toggle", label: "Toggle" },
          ]}
        />
      </>,
    );
    const checkbox = screen.getByRole("checkbox", { name: "Stage all" });
    await user.tab();
    expect(document.activeElement).toBe(checkbox);
    await user.keyboard(" ");
    expect(checkbox.getAttribute("aria-checked")).toBe("true");
    const control = screen.getByRole("switch", { name: "Automatic sweep" });
    await user.tab();
    expect(document.activeElement).toBe(control);
    await user.keyboard(" ");
    expect(control.getAttribute("aria-checked")).toBe("true");
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("radio", { name: "Auto" }));
    await user.keyboard("{ArrowDown}");
    const toggle = screen.getByRole("radio", { name: "Toggle" });
    expect(document.activeElement).toBe(toggle);
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    expect(onValueChange).toHaveBeenCalledWith("toggle");
  });

  test("tabs and the segmented control move with the arrow keys, and the control keeps one value", async () => {
    const onValueChange = vi.fn();
    const user = setup(
      <>
        <Tabs
          aria-label="Panes"
          tabs={[
            { value: "changes", label: "Changes", panel: "Changed files" },
            { value: "terminal", label: "Terminal", panel: "Terminal output" },
          ]}
        />
        <SegmentedControl
          aria-label="Device"
          defaultValue="auto"
          onValueChange={onValueChange}
          options={[
            { value: "auto", label: "Auto" },
            { value: "gpu", label: "GPU" },
          ]}
        />
      </>,
    );
    await user.tab();
    expect(document.activeElement).toBe(screen.getByRole("tab", { name: "Changes" }));
    await user.keyboard("{ArrowRight}");
    const terminal = screen.getByRole("tab", { name: "Terminal" });
    expect(document.activeElement).toBe(terminal);
    await user.keyboard("{Enter}");
    expect(terminal.getAttribute("aria-selected")).toBe("true");
    expect(screen.getByRole("tabpanel").textContent).toBe("Terminal output");
    const auto = screen.getByRole("button", { name: "Auto" });
    const gpu = screen.getByRole("button", { name: "GPU" });
    auto.focus();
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
  test("a tooltip shows on focus or hover, keeping the label as the name, and a pressable button toggles", async () => {
    const user = setup(
      <>
        <IconButton label="Open settings" icon={<Settings />} />
        <IconButton label="Edit" tooltip="Empty the field first" icon={<Settings />} />
        <IconButton label="Sidebar" icon={<Settings />} defaultPressed={false} />
      </>,
    );
    const button = screen.getByRole("button", { name: "Open settings" });
    await user.tab();
    expect(document.activeElement).toBe(button);
    expect(await screen.findByText("Open settings")).toBeTruthy();
    await user.hover(screen.getByRole("button", { name: "Edit" }));
    expect(await screen.findByText("Empty the field first")).toBeTruthy();
    const sidebar = screen.getByRole("button", { name: "Sidebar" });
    await user.click(sidebar);
    expect(sidebar.getAttribute("aria-pressed")).toBe("true");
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

describe("Scroll area", () => {
  test("a labelled scroll area is a named region, and an unlabelled one has no role or name", () => {
    render(
      <>
        <ScrollArea aria-label="Sessions">Rows</ScrollArea>
        <ScrollArea>More rows</ScrollArea>
      </>,
    );
    expect(screen.getAllByRole("region").map((region) => region.textContent)).toEqual(["Rows"]);
    expect(screen.getByRole("region", { name: "Sessions" })).toBeTruthy();
    expect(document.querySelectorAll("[aria-label]")).toHaveLength(1);
  });
});

describe("Row", () => {
  test("is one button named by its title, and a control at its end works apart from it", async () => {
    const open = vi.fn();
    const archive = vi.fn();
    const user = setup(
      <Row
        title="Fix the test"
        detail="Wants to push"
        chosen
        onClick={open}
        end={<IconButton label="Archive" icon={<Settings />} onClick={archive} />}
      />,
    );
    const row = screen.getByRole("button", { name: "Fix the test", current: true });
    expect(row.getAttribute("aria-describedby")).toBe(screen.getByText("Wants to push").id);
    await user.click(screen.getByRole("button", { name: "Archive" }));
    expect(archive).toHaveBeenCalledOnce();
    expect(open).not.toHaveBeenCalled();
    await user.click(row);
    expect(open).toHaveBeenCalledOnce();
  });

  test("is no button without an action, and does nothing when disabled", async () => {
    const open = vi.fn();
    const user = setup(
      <>
        <Row title="Only shown" />
        <Row title="Off" disabled onClick={open} />
      </>,
    );
    expect(screen.getAllByRole("button")).toHaveLength(1);
    await user.click(screen.getByRole("button", { name: "Off" }));
    expect(open).not.toHaveBeenCalled();
  });
});

describe("NeedsYouCard", () => {
  test("folds to its title from the keyboard and keeps what was typed", async () => {
    const folded = vi.fn();
    const user = setup(
      <NeedsYouCard
        icon={<Settings />}
        title="Which name?"
        actions={<Button>Send</Button>}
        onOpenChange={folded}
      >
        <Input aria-label="Name" />
      </NeedsYouCard>,
    );
    expect(screen.getByRole("region", { name: "Which name?" })).toBeTruthy();
    await user.type(screen.getByRole("textbox", { name: "Name" }), "basket");
    const title = screen.getByRole("button", { name: "Which name?", expanded: true });
    title.focus();
    await user.keyboard("{Enter}");
    expect(folded).toHaveBeenLastCalledWith(false);
    await waitFor(() => expect(screen.queryByRole("textbox")).toBeNull());
    expect(screen.queryByRole("button", { name: "Send" })).toBeNull();
    await user.keyboard("{Enter}");
    expect(await screen.findByRole("textbox", { name: "Name" })).toHaveProperty("value", "basket");
  });
});
