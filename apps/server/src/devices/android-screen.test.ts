import { describe, expect, test } from "vite-plus/test";
import { readScreen, readSize } from "./android-screen.ts";

const size = { width: 100, height: 200 };

type Children = string[];
function node(
  type: string,
  bounds: string,
  more: Record<string, string> = {},
  inside: Children = [],
) {
  const all = {
    class: `android.widget.${type}`,
    package: "com.example.app",
    enabled: "true",
    bounds,
    ...more,
  };
  const written = Object.entries(all)
    .map(([name, value]) => ` ${name}="${value}"`)
    .join("");
  return inside.length ? `<node${written}>${inside.join("")}</node>` : `<node${written} />`;
}
const window = (more: string, inside: Children) =>
  `<window index="0" ${more}><hierarchy rotation="0">${inside.join("")}</hierarchy></window>`;
const app = (inside: Children) =>
  window(`type="TYPE_APPLICATION" active="true" bounds="[0,0][100,200]"`, inside);

const read = (printed: string) =>
  readScreen(printed, size).items.map(({ kind, text, states }) =>
    [kind, text, ...states].join(" ").trim(),
  );

describe("the screen of an Android device", () => {
  test("is a short list of what can be read or touched", () => {
    const row = node("LinearLayout", "[0,20][100,40]", { clickable: "true" }, [
      node("TextView", "[0,20][50,30]", { text: "Oat milk" }),
      node("TextView", "[0,30][50,40]", { text: "2 bottles" }),
      node("CheckBox", "[80,20][100,40]", { checkable: "true", checked: "true" }),
    ]);
    const screen = app([
      node("FrameLayout", "[0,0][100,200]", {}, [
        node("TextView", "[0,0][100,20]", { text: "Shopping &amp; &#127819;" }),
        node("ScrollView", "[0,20][100,180]", { scrollable: "true" }, [row]),
        node("ImageButton", "[80,180][100,200]", { clickable: "true", "content-desc": "Add" }),
        node("View", "[0,180][20,200]", {
          clickable: "true",
          "resource-id": "com.example.app:id/menu",
        }),
        node("ImageView", "[20,180][40,200]"),
      ]),
    ]);
    expect(read(screen)).toEqual([
      "text Shopping & 🍋",
      "list  scrolls",
      "item Oat milk, 2 bottles",
      "checkbox  on",
      "button Add",
      "item (menu)",
    ]);
    const { app: name, hasKeyboard, items } = readScreen(screen, size);
    expect([name, hasKeyboard]).toEqual(["com.example.app", false]);
    expect(items[0]).toMatchObject({ from: { x: 0, y: 0 }, to: { x: 1, y: 0.1 } });
  });

  test("tells a field by its hint, so that it stays the same when its text changes", () => {
    const field = (text: string) =>
      readScreen(
        app([node("EditText", "[0,0][100,20]", { text, hint: "Name", focused: "true" })]),
        size,
      ).items[0]!;
    expect(field("Name").text).toBe("Name");
    expect(field("Oat milk")).toMatchObject({
      kind: "field",
      text: "Oat milk (Name)",
      states: ["focused"],
    });
    expect(field("Oat milk").name).toBe(field("Name").name);
  });

  test("never holds what is in a field for a password", () => {
    expect(
      read(app([node("EditText", "[0,0][100,20]", { text: "secret", password: "true" })])),
    ).toEqual(["field  password"]);
  });

  test("reads a text with quotes, which is written between single ones", () => {
    const quoted = `<node class='android.widget.TextView' text='say "a&apos;b" > c' bounds="[0,0][9,9]" />`;
    expect(read(app([quoted]))).toEqual([`text say "a'b" > c`]);
  });

  test("leaves out what is outside it or below the keyboard", () => {
    const screen = [
      window(`type="TYPE_INPUT_METHOD" active="false" bounds="[0,120][100,200]"`, [
        node("View", "[0,120][10,130]", { clickable: "true", "content-desc": "q" }),
      ]),
      app([
        node("Button", "[0,100][100,140]", { clickable: "true", text: "Half" }),
        node("Button", "[0,140][100,160]", { clickable: "true", text: "Covered" }),
        node("Button", "[0,-40][100,0]", { clickable: "true", text: "Above" }),
      ]),
    ].join("");
    const { items, hasKeyboard } = readScreen(screen, size);
    expect(hasKeyboard).toBe(true);
    expect(items.map(({ text, from, to }) => ({ text, from: from.y, to: to.y }))).toEqual([
      { text: "Half", from: 0.5, to: 0.6 },
    ]);
  });

  test("reads the only window that an earlier Android prints, and says when it cannot", () => {
    const plain = `<?xml version='1.0'?><hierarchy rotation="0">${node("TextView", "[0,0][9,9]", { text: "Hi" })}</hierarchy>`;
    expect(read(plain)).toEqual(["text Hi"]);
    expect(() => read("cat: no such file")).toThrow("The screen could not be read");
  });
});

test("the size is that of the main display, not of the one that a video uses", () => {
  const printed =
    "Display: mDisplayId=117\n cur=460x1024\nDisplay: mDisplayId=0 (organized)\n cur=2400x1080\n";
  expect(readSize(printed)).toEqual({ width: 2400, height: 1080 });
  expect(() => readSize("Display: mDisplayId=117\n cur=460x1024\n")).toThrow("how large");
});
