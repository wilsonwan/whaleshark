import { expect, test } from "vite-plus/test";
import {
  pageMarkCommand,
  pageMarkResult,
  pageProperties,
  validPageStyle,
} from "./browser-marks.ts";

test("the marking bridge takes bounded coordinates and only fixed style edits", () => {
  for (const command of [
    { kind: "pick", x: 0, y: 1 },
    { kind: "box", x: 0.1, y: 0.1, width: 0.5, height: 0.8 },
    { kind: "style", property: "font-size", value: "40px" },
    { kind: "style", property: "font-family", value: "System, sans-serif" },
    { kind: "style", property: "background-color", value: "#aabbcc" },
    { kind: "style", property: "margin", value: "-8px 0 10px auto" },
    { kind: "style", property: "opacity", value: "0.75" },
    { kind: "style", property: "width", value: "" },
  ])
    expect(pageMarkCommand.safeParse(command).success).toBe(true);
  for (const command of [
    { kind: "pick", x: NaN, y: 0 },
    { kind: "box", x: 0.9, y: 0, width: 0.2, height: 1 },
    { kind: "style", property: "font-size", value: "40px", selector: "body" },
    { kind: "style", property: "color", value: "var(--custom)" },
    { kind: "style", property: "background-color", value: "url(x)" },
    { kind: "style", property: "display", value: "none" },
    { kind: "style", property: "padding", value: "-1px" },
    { kind: "style", property: "font-family", value: "serif; color: red" },
    { kind: "refresh", script: "alert(1)" },
  ])
    expect(pageMarkCommand.safeParse(command).success).toBe(false);
  expect(validPageStyle("opacity", "1.1")).toBe(false);
  const reply = { viewport: { width: 300, height: 150 }, elements: [], matched: false, hit: null };
  expect(pageMarkResult.safeParse({ ...reply, frame: "data:image/jpeg;base64,AAAA" }).success).toBe(
    true,
  );
  expect(pageMarkResult.safeParse({ ...reply, frame: "file:///page" }).success).toBe(false);
});

test("a clipped selection can have zero area but a hover or a new box cannot", () => {
  const edge = { x: 1, y: 0.4, width: 0, height: 0.1 };
  const element = {
    ...edge,
    id: 1,
    text: "Buy",
    role: "button",
    selector: "#buy",
    styles: Object.fromEntries(pageProperties.map((name) => [name, ""])),
    changes: [],
  };
  const reply = {
    viewport: { width: 300, height: 150 },
    elements: [element],
    matched: false,
    hit: null,
  };
  expect(pageMarkResult.safeParse(reply).success).toBe(true);
  expect(pageMarkResult.safeParse({ ...reply, hit: edge }).success).toBe(false);
  expect(pageMarkCommand.safeParse({ kind: "box", ...edge }).success).toBe(false);
  expect(
    pageMarkResult.safeParse({ ...reply, elements: [{ ...element, width: 0.1 }] }).success,
  ).toBe(false);
});
