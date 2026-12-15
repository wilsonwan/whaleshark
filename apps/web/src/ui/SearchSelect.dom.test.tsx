import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { expect, test, vi } from "vite-plus/test";
import { Select } from "./SearchSelect";

test("search uses display names and returns the id, keeping unavailable options disabled", async () => {
  const user = userEvent.setup();
  const choose = vi.fn();
  render(
    <Select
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

test("any icon gets the standard size, in the closed control and in the list", async () => {
  const user = userEvent.setup();
  const icon = <svg data-testid="icon" width={24} height={24} />;
  render(<Select aria-label="Place" icon={icon} items={[{ label: "One", value: "1", icon }]} />);
  await user.click(screen.getByRole("combobox", { name: "Place" }));
  await screen.findByRole("option", { name: "One" });
  const icons = screen.getAllByTestId("icon");
  expect(icons).toHaveLength(2);
  for (const each of icons) expect(each.parentElement!.className).toContain("[&_svg]:size-3.5");
});
