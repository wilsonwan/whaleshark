import { render, screen } from "@testing-library/react";
import { expect, test } from "vite-plus/test";
import { Progress } from "./Progress";

test("says how far a task is, and nothing while that is not known", () => {
  const { rerender } = render(<Progress aria-label="Download" value={30} />);
  const bar = screen.getByRole("progressbar", { name: "Download" });
  expect(bar.getAttribute("aria-valuenow")).toBe("30");
  expect(bar.getAttribute("aria-valuemax")).toBe("100");
  rerender(<Progress aria-label="Download" value={null} />);
  expect(bar.getAttribute("aria-valuenow")).toBeNull();
});
