import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { expect, test } from "vite-plus/test";
import { layOutTabs } from "../test/tab-widths";
import { Tabs, type TabItem } from "./Tabs";
import { TooltipProvider } from "./Tooltip";

const tabNames = () => screen.getAllByRole("tab").map((tab) => tab.textContent);

function renderBar() {
  render(
    <TooltipProvider>
      <Tabs
        aria-label="Tools"
        bar={{ drags: false, end: <button>Make wide</button> }}
        tabs={[
          { value: "git", label: "Git", panel: "Commits" },
          { value: "files", label: "Files", panel: "Tree" },
          { value: "browser", label: "Browser", panel: "Page" },
          { value: "details", label: "Details", panel: "Facts", disabled: true },
        ]}
      />
    </TooltipProvider>,
  );
  return userEvent.setup();
}

test("tabs that do not fit are chosen from the menu, and the chosen one keeps its place in the bar", async () => {
  layOutTabs({ bar: 170, tab: () => 60 });
  const user = renderBar();
  expect(tabNames()).toEqual(["Git", "Files"]);
  await user.click(screen.getByRole("button", { name: "More tabs" }));
  const menu = within(await screen.findByRole("menu"));
  expect(menu.getAllByRole("menuitem").map((item) => item.textContent)).toEqual([
    "Browser",
    "Details",
  ]);
  expect(menu.getByRole("menuitem", { name: "Details" }).getAttribute("aria-disabled")).toBe(
    "true",
  );
  await user.click(menu.getByRole("menuitem", { name: "Browser" }));
  expect(tabNames()).toEqual(["Git", "Browser"]);
  expect(screen.getByRole("tab", { name: "Browser" }).getAttribute("aria-selected")).toBe("true");
  expect(screen.getByRole("tabpanel").textContent).toBe("Page");
});

test("a tab that lacks a part of a pixel does not fit", () => {
  layOutTabs({ bar: 252, tab: () => 60 });
  renderBar();
  expect(tabNames()).toEqual(["Git", "Files", "Browser", "Details"]);
  cleanup();
  layOutTabs({ bar: 252, tab: () => 60, lacks: 0.45 });
  renderBar();
  expect(tabNames()).toEqual(["Git", "Files", "Browser"]);
});

test("a larger text size leaves less room for tabs, as gaps and the menu grow with it", () => {
  const shownIn = (bar: number, scale: number) => {
    cleanup();
    layOutTabs({ bar, tab: () => 60, scale });
    renderBar();
    return tabNames().length;
  };
  expect([shownIn(252, 1), shownIn(254, 1.25), shownIn(255, 1.25)]).toEqual([4, 3, 4]);
  expect([shownIn(160, 1), shownIn(169, 1.25), shownIn(170, 1.25)]).toEqual([2, 1, 2]);
});

test("a long tab may be wider at a larger text size", () => {
  layOutTabs({ bar: 972, tab: () => 60, lacks: 200, scale: 1.25 });
  renderBar();
  expect(tabNames()).toEqual(["Git", "Files", "Browser"]);
  cleanup();
  layOutTabs({ bar: 972, tab: () => 60, lacks: 200 });
  renderBar();
  expect(tabNames()).toEqual(["Git", "Files", "Browser", "Details"]);
});

type Counts = Partial<Record<"threads" | "decisions", number>>;

function Counted({
  counts,
  value,
  ownLine = false,
}: {
  counts: Counts;
  value: string;
  ownLine?: boolean;
}) {
  const [chosen, setChosen] = useState(value);
  const tabs: TabItem<string>[] = [
    { value: "threads", label: "Threads" },
    { value: "context", label: "Context" },
    { value: "decisions", label: "Decisions" },
  ];
  const { threads, decisions } = counts;
  if (threads)
    Object.assign(tabs[0]!, {
      name: `Threads, ${threads} for you`,
      count: { number: threads, tone: "asks" },
    });
  if (decisions)
    Object.assign(tabs[2]!, {
      name: `Decisions, ${decisions} new`,
      count: { number: decisions, tone: "accent" },
    });
  return (
    <TooltipProvider>
      <Tabs
        tabs={tabs}
        value={chosen}
        onValueChange={setChosen}
        bar={{ drags: false, ownLine, end: <button>Make wide</button> }}
      />
    </TooltipProvider>
  );
}

const more = () => screen.getByRole("button", { name: /^More tabs/ });
const moreMark = () => more().querySelector("[data-mark]")?.getAttribute("data-mark");

test("a number stands beside the part of a tab that is cut", () => {
  render(<Counted counts={{ threads: 12 }} value="threads" />);
  const tab = screen.getByRole("tab", { name: "Threads, 12 for you" });
  expect(tab.textContent).toBe("Threads 12");
  expect(tab.querySelector(".truncate")?.textContent).toBe("Threads");
});

test("the button of the menu says what its tabs count, and what waits wins over what is new", () => {
  layOutTabs({ bar: 110, tab: () => 60 });
  const { rerender } = render(<Counted counts={{}} value="context" />);
  expect(tabNames()).toEqual(["Context"]);
  expect([more().getAttribute("aria-label"), moreMark()]).toEqual(["More tabs", undefined]);
  rerender(<Counted counts={{ decisions: 1 }} value="context" />);
  expect([more().getAttribute("aria-label"), moreMark()]).toEqual([
    "More tabs, Decisions, 1 new",
    "accent",
  ]);
  rerender(<Counted counts={{ threads: 2, decisions: 1 }} value="context" />);
  expect([more().getAttribute("aria-label"), moreMark()]).toEqual([
    "More tabs, Threads, 2 for you, Decisions, 1 new",
    "asks",
  ]);
  rerender(<Counted counts={{}} value="context" />);
  expect([more().getAttribute("aria-label"), moreMark()]).toEqual(["More tabs", undefined]);
});

test("the menu shows the numbers of its tabs, also where the bar has room for dots only", async () => {
  layOutTabs({ bar: 110, tab: () => 60 });
  const user = userEvent.setup();
  render(<Counted counts={{ threads: 2, decisions: 1 }} value="threads" />);
  expect(screen.getByRole("tab").querySelector("[data-mark=asks]")).toBeTruthy();
  expect(screen.getByRole("tab").textContent).toBe("Threads");
  await user.click(more());
  const entry = await screen.findByRole("menuitem", { name: "Decisions, 1 new" });
  expect(within(entry).getByText("1")).toBeTruthy();
  expect(entry.querySelector("[data-mark]")).toBeNull();
  await user.click(entry);
  expect(screen.getByRole("tab").getAttribute("aria-label")).toBe("Decisions, 1 new");
  expect(more().getAttribute("aria-label")).toBe("More tabs, Threads, 2 for you");
});

test("a tab in the menu that counts more needs more room to come back", () => {
  const wide = (tab: HTMLElement) => 80 + 10 * (tab.textContent?.match(/\d/g)?.length ?? 0);
  layOutTabs({ bar: 340, buttons: 80, tab: wide });
  const { rerender } = render(<Counted counts={{ threads: 2, decisions: 1 }} value="threads" />);
  expect(tabNames()).toEqual(["Threads 2", "Context"]);
  rerender(<Counted counts={{ threads: 2 }} value="threads" />);
  expect(tabNames()).toEqual(["Threads 2", "Context", "Decisions"]);
  rerender(<Counted counts={{ threads: 2, decisions: 1 }} value="threads" />);
  expect(tabNames()).toEqual(["Threads 2", "Context"]);
});

test("tabs that may have a line of their own get it before one goes into the menu", () => {
  layOutTabs({ bar: 330, buttons: 100, tab: () => 100 });
  const { rerender } = render(<Counted counts={{}} value="threads" ownLine />);
  expect(tabNames()).toEqual(["Threads", "Context", "Decisions"]);
  rerender(<Counted counts={{}} value="threads" />);
  expect(tabNames()).toEqual(["Threads"]);
});

test("a tab comes back from the menu when a smaller text size makes room for it", () => {
  layOutTabs({ bar: 150, tab: () => 80, scale: 1.25 });
  const { rerender } = render(<Counted counts={{}} value="decisions" />);
  expect(tabNames()).toEqual(["Decisions"]);
  layOutTabs({ bar: 150, tab: () => 50 });
  rerender(<Counted counts={{}} value="decisions" />);
  expect(tabNames()).toEqual(["Threads", "Decisions"]);
});

test("at a larger text size tabs leave the line of the buttons before a word is cut", () => {
  const ownLine = () => !!document.querySelector(".flex-wrap > [data-tab-bar]");
  const lookAt = (bar: number, scale: number) => {
    cleanup();
    layOutTabs({ bar, buttons: 100, tab: () => 100, scale });
    render(<Counted counts={{}} value="threads" ownLine />);
    expect(tabNames()).toEqual(["Threads", "Context", "Decisions"]);
    return ownLine();
  };
  expect([lookAt(412, 1), lookAt(414, 1.25), lookAt(415, 1.25)]).toEqual([false, true, false]);
});
