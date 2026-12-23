import { fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, expect, test, vi } from "vite-plus/test";
import { Stepper } from "./Stepper";

const rect = (left: number, top: number, width: number, height: number) =>
  ({
    left,
    top,
    width,
    height,
    right: left + width,
    bottom: top + height,
  }) as DOMRect;

const showPopover = vi.fn();

beforeEach(() => {
  vi.stubGlobal("devicePixelRatio", 1);
  HTMLElement.prototype.showPopover = showPopover;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement,
  ) {
    return this.dataset.step === "larger" ? rect(180, 100, 20, 20) : rect(100, 100, 100, 20);
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  delete (HTMLElement.prototype as Partial<HTMLElement>).showPopover;
});

function Zoom({ movesPage = true }) {
  const [value, setValue] = useState(100);
  return (
    <Stepper
      name="Zoom"
      movesPage={movesPage}
      text={`${value} %`}
      smaller={value - 10}
      larger={value + 10}
      onValueChange={setValue}
    />
  );
}

const group = () => document.querySelector<HTMLElement>('[role="group"]')!;
const press = (detail = 1) =>
  fireEvent.click(screen.getByRole("button", { name: "Zoom: larger", hidden: true }), {
    detail,
    clientX: 190,
    clientY: 110,
  });

test("a pressed button stays where the pointer is on the screen while the page zooms", () => {
  render(<Zoom />);
  press();
  expect(screen.getByText("110 %")).toBeTruthy();
  expect(showPopover).toHaveBeenCalledOnce();
  expect(group().style).toMatchObject({ left: "100px", top: "100px" });
  vi.stubGlobal("devicePixelRatio", 2);
  fireEvent(window, new Event("resize"));
  expect(group().style).toMatchObject({ left: "5px", top: "45px" });
  fireEvent.pointerMove(window, { clientX: 150, clientY: 110 });
  expect(group().getAttribute("popover")).toBe("manual");
  fireEvent.pointerMove(window, { clientX: 150, clientY: 300 });
  expect(group().getAttribute("popover")).toBeNull();
  expect(group().style.left).toBe("");
});

test("nothing is held for the keyboard, or where the size moves nothing", () => {
  const { rerender } = render(<Zoom />);
  press(0);
  rerender(<Zoom movesPage={false} />);
  press();
  expect(group().getAttribute("popover")).toBeNull();
});
