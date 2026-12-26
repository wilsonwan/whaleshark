import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, expect, test, vi } from "vite-plus/test";
import { bothColumnsFrom, ListDetail, moveAmongRows, useListBeside } from "./ListDetail";

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const room = (width: number) =>
  vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
const widths = { default: 400, min: 280 };
const ignore = () => {};
const mounted = vi.fn<() => void>();

function Detail({ name, onBack }: { name: string; onBack: () => void }) {
  const beside = useListBeside();
  return (
    <>
      <h2 data-focus="" tabIndex={-1}>
        {name}
      </h2>
      <input aria-label="Field" />
      {!beside && <button onClick={onBack}>Back</button>}
    </>
  );
}

function List({ chosen, choose }: { chosen?: string; choose: (name: string) => void }) {
  useState(mounted);
  const [used, setUsed] = useState<string>();
  return (
    <ul data-focus="" tabIndex={-1} aria-label="Fruit" onKeyDown={moveAmongRows}>
      {["Apple", "Pear", "Plum"].map((name) => (
        <li key={name}>
          <button
            data-row=""
            data-current={used === name ? "" : undefined}
            aria-current={chosen === name || undefined}
            onFocus={() => setUsed(name)}
            onClick={() => choose(name)}
          >
            {name}
          </button>
        </li>
      ))}
    </ul>
  );
}

function Page({
  start,
  width = 400,
  onWidth = ignore,
  canClose,
}: {
  start?: string;
  width?: number;
  onWidth?: (width: number, done: boolean) => void;
  canClose?: () => boolean;
}) {
  const [chosen, choose] = useState(start);
  return (
    <ListDetail
      name="fruit"
      list={<List chosen={chosen} choose={choose} />}
      detail={chosen && <Detail name={chosen} onBack={() => choose(undefined)} />}
      empty="Choose a fruit"
      width={width}
      widths={widths}
      onWidthChange={onWidth}
      place={chosen}
      onClose={() => choose(undefined)}
      canClose={canClose}
    />
  );
}

const row = (name: string) => screen.getByRole("button", { name, hidden: true });
const open = (name: string) => {
  act(() => row(name).focus());
  fireEvent.click(row(name));
};
const press = (key: string, target: Element = document.activeElement!) =>
  fireEvent.keyDown(target, { key });

test("with room for both, the chosen one opens beside the list and Escape returns to its row", () => {
  room(bothColumnsFrom);
  render(<Page />);
  expect(screen.getByText("Choose a fruit")).toBeTruthy();
  expect(document.activeElement).toBe(screen.getByRole("list", { name: "Fruit" }));
  press("ArrowDown");
  press("ArrowDown");
  expect(document.activeElement).toBe(row("Pear"));
  press("End");
  press("ArrowDown");
  expect(document.activeElement).toBe(row("Plum"));
  press("Home");
  expect(document.activeElement).toBe(row("Apple"));
  open("Pear");
  expect(document.activeElement?.textContent).toBe("Pear");
  expect(document.activeElement?.tagName).toBe("H2");
  expect(row("Pear").closest("[hidden]")).toBeNull();
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  press("Escape");
  expect(screen.getByText("Choose a fruit")).toBeTruthy();
  expect(document.activeElement).toBe(row("Pear"));
});

test("without room, the chosen one takes the list's place and the same list comes back", () => {
  room(bothColumnsFrom - 1);
  mounted.mockClear();
  render(<Page />);
  expect(screen.queryByText("Choose a fruit")).toBeNull();
  expect(screen.queryByRole("separator")).toBeNull();
  open("Plum");
  expect(screen.queryByRole("list", { name: "Fruit" })).toBeNull();
  expect(row("Plum").closest("[hidden]")).toBeTruthy();
  fireEvent.click(screen.getByRole("button", { name: "Back" }));
  expect(document.activeElement).toBe(row("Plum"));
  expect(mounted).toHaveBeenCalledTimes(1);
});

test("a list that has no room is not made before it is shown", () => {
  room(500);
  mounted.mockClear();
  render(<Page start="Apple" />);
  expect(mounted).not.toHaveBeenCalled();
  press("Escape");
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(document.activeElement).toBe(screen.getByRole("list", { name: "Fruit" }));
});

test("Escape in a field, below something open, or refused by the page closes nothing", () => {
  room(bothColumnsFrom);
  const canClose = vi.fn(() => false);
  render(<Page start="Apple" canClose={canClose} />);
  press("Escape", screen.getByLabelText("Field"));
  const menu = document.body.appendChild(document.createElement("div"));
  menu.setAttribute("role", "menu");
  press("Escape", document.body);
  menu.remove();
  expect(canClose).not.toHaveBeenCalled();
  press("Escape", document.body);
  expect(canClose).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("heading", { name: "Apple" })).toBeTruthy();
});

test.each([
  [1440, 400],
  [1920, 400],
  [2560, 480],
  [3840, 520],
])("the list follows the window at %i pixels until resized", (windowWidth, expected) => {
  vi.stubGlobal("innerWidth", windowWidth);
  room(windowWidth - 420);
  const onWidth = vi.fn();
  const { rerender } = render(<Page onWidth={onWidth} />);
  const handle = screen.getByRole("separator", { name: "Resize fruit" });
  expect(handle.getAttribute("aria-valuenow")).toBe(String(expected));
  expect(onWidth).not.toHaveBeenCalled();
  press("ArrowRight", handle);
  expect(onWidth).toHaveBeenLastCalledWith(expected + 16, true);
  rerender(<Page width={350} onWidth={onWidth} />);
  expect(handle.getAttribute("aria-valuenow")).toBe("350");
  fireEvent.doubleClick(handle);
  expect(onWidth).toHaveBeenLastCalledWith(400, true);
});

test("manual list widths cross the old default and double click still resets", () => {
  vi.stubGlobal("innerWidth", 2560);
  room(2100);
  function Resizable() {
    const [width, resize] = useState(400);
    return <Page width={width} onWidth={resize} />;
  }
  render(<Resizable />);
  const handle = screen.getByRole("separator", { name: "Resize fruit" });
  for (const width of [464, 448, 432, 416, 399, 383]) {
    press("ArrowLeft", handle);
    expect(handle.getAttribute("aria-valuenow")).toBe(String(width));
  }
  fireEvent.doubleClick(handle);
  expect(handle.getAttribute("aria-valuenow")).toBe("480");
});

test("the width changes with the keyboard, keeps the detail its room and returns to the default", () => {
  room(bothColumnsFrom);
  const onWidth = vi.fn<(width: number, done: boolean) => void>();
  render(<Page onWidth={onWidth} />);
  const handle = screen.getByRole("separator", { name: "Resize fruit" });
  expect(handle.getAttribute("aria-valuemax")).toBe("420");
  press("ArrowRight", handle);
  expect(onWidth).toHaveBeenLastCalledWith(416, true);
  press("ArrowLeft", handle);
  expect(onWidth).toHaveBeenLastCalledWith(384, true);
  fireEvent.doubleClick(handle);
  expect(onWidth).toHaveBeenLastCalledWith(400, true);
});
