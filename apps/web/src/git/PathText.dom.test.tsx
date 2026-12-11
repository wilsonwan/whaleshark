import { render } from "@testing-library/react";
import { describe, expect, test } from "vite-plus/test";
import { PathText } from "./PathText";

describe("PathText", () => {
  test("shows a newline and a right-to-left override as visible codes, never as themselves", () => {
    const { container } = render(<PathText text={"a\nb‮c.ts"} />);
    expect(container.textContent).toContain("a\\nb");
    expect(container.textContent).not.toContain("\n");
    const marks = [...container.querySelectorAll<HTMLElement>("[data-hidden-character]")];
    expect(marks.map((mark) => mark.dataset.hiddenCharacter)).toEqual(["U+202E"]);
  });

  test("draws an ordinary path as plain text", () => {
    const { container } = render(<PathText text="src/app.ts" />);
    expect(container.textContent).toBe("src/app.ts");
    expect(container.querySelector("[data-hidden-character]")).toBeNull();
  });
});
