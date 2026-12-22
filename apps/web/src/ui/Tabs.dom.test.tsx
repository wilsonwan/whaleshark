import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { Tabs } from "./Tabs";
import { TooltipProvider } from "./Tooltip";

afterEach(() => vi.restoreAllMocks());

function layOut({ bar, tab }: { bar: number; tab: number }) {
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockReturnValue(bar);
  vi.spyOn(HTMLElement.prototype, "scrollWidth", "get").mockReturnValue(bar);
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.tabSlot || this.role === "tab" ? tab : 0;
  });
}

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

test("a bar with room for all tabs has no menu", () => {
  layOut({ bar: 500, tab: 60 });
  renderBar();
  expect(tabNames()).toEqual(["Git", "Files", "Browser", "Details"]);
  expect(screen.queryByRole("button", { name: "More tabs" })).toBeNull();
});

test("tabs that do not fit are chosen from the menu, and the chosen one keeps its place in the bar", async () => {
  layOut({ bar: 170, tab: 60 });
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
