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
