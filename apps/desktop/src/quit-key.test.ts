import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, test, vi } from "vite-plus/test";
import { installQuitKeyBridge, QuitKey, watchQuitKey, type QuitHint } from "./quit-key";
import { quitKeyChannels } from "./window-channels";

type Input = Parameters<QuitKey["takes"]>[0];

const plain: Input = {
  type: "keyDown",
  key: "q",
  code: "KeyQ",
  isAutoRepeat: false,
  control: false,
  shift: false,
  alt: false,
  meta: false,
};
const ctrlQ: Input = { ...plain, control: true };

let quit: ReturnType<typeof vi.fn<() => void>>;
let hints: (QuitHint | null)[];
let key: QuitKey;

beforeEach(() => {
  vi.useFakeTimers();
  quit = vi.fn<() => void>();
  hints = [];
  key = new QuitKey({ quit, hint: (hint) => hints.push(hint) });
});
afterEach(() => {
  vi.useRealTimers();
});

const wait = (ms: number) => vi.advanceTimersByTime(ms);
const press = (input: Partial<Input> = {}) => key.takes({ ...ctrlQ, ...input });
const repeat = (input: Partial<Input> = {}) => press({ isAutoRepeat: true, ...input });

/** Presses the keys and holds them down, with the first repeat after half a second. */
function hold(ms: number, gap = 100, delay = 500) {
  press();
  let at = 0;
  for (let next = delay; next <= ms; next += gap) {
    wait(next - at);
    at = next;
    repeat();
  }
  wait(ms - at);
}

describe("hold", () => {
  test("one press shows the words for a while and never quits, however long nothing comes", () => {
    expect(press()).toBe(true);
    expect(hints).toEqual(["hold"]);
    wait(1499);
    expect(hints).toEqual(["hold"]);
    wait(1);
    expect(hints).toEqual(["hold", null]);
    wait(600_000);
    expect(quit).not.toHaveBeenCalled();
  });

  test.each([
    [1199, 0],
    [1200, 1],
  ])("a repeat %i ms after the press quits %i times", (ms, times) => {
    press();
    wait(ms - 100);
    repeat();
    wait(100);
    repeat();
    wait(60_000);
    expect(quit).toHaveBeenCalledTimes(times);
  });

  test.each([
    [500, 1],
    [501, 0],
  ])("a second press %i ms after the first quits %i times, without a wait", (ms, times) => {
    press();
    wait(ms);
    press();
    expect(quit).toHaveBeenCalledTimes(times);
    wait(60_000);
    expect(quit).toHaveBeenCalledTimes(times);
  });

  test("a press that comes too late is a new first press", () => {
    press();
    wait(800);
    press();
    wait(400);
    press();
    expect(quit).toHaveBeenCalledOnce();
  });

  test("a full hold asks to let go, and quits only once the repeats have stopped", () => {
    hold(5000);
    expect(hints).toEqual(["hold", "release"]);
    wait(299);
    expect(quit).not.toHaveBeenCalled();
    wait(1);
    expect(quit).toHaveBeenCalledOnce();
    expect(hints).toEqual(["hold", "release", null]);
  });

  test.each([
    ["quick", 30, 200],
    ["slow", 500, 1500],
    ["very slow", 900, 1500],
  ])("with %s repeats it waits for the right time", (_name, gap, ms) => {
    press();
    for (let at = 0; at < 3000; at += gap) {
      wait(gap);
      repeat();
      expect(quit).not.toHaveBeenCalled();
    }
    wait(ms - 1);
    expect(quit).not.toHaveBeenCalled();
    wait(1);
    expect(quit).toHaveBeenCalledOnce();
  });

  test("the wait before the first repeat does not count as a time between repeats", () => {
    hold(1300, 40, 1000);
    wait(200);
    expect(quit).toHaveBeenCalledOnce();
  });

  test("with one repeat only, it waits as long as it ever does", () => {
    press();
    wait(2000);
    repeat();
    wait(1499);
    expect(quit).not.toHaveBeenCalled();
    wait(1);
    expect(quit).toHaveBeenCalledOnce();
  });

  test("a press after a full hold quits at once", () => {
    hold(1500);
    wait(100);
    press();
    expect(quit).toHaveBeenCalledOnce();
  });
});

describe("press twice", () => {
  beforeEach(() => key.choose("twice"));

  test("holding never quits, and the words stay until it ends", () => {
    hold(3000);
    expect(hints).toEqual(["twice"]);
    wait(1500);
    expect(hints).toEqual(["twice", null]);
    wait(60_000);
    expect(quit).not.toHaveBeenCalled();
  });

  test.each([
    [500, 1],
    [501, 0],
  ])("a second press %i ms after the first quits %i times", (ms, times) => {
    press();
    wait(ms);
    press();
    expect(quit).toHaveBeenCalledTimes(times);
  });
});

test("at once quits at the first press, without words, and its repeats do nothing", () => {
  key.choose("once");
  expect(press()).toBe(true);
  expect(repeat()).toBe(true);
  wait(60_000);
  expect(quit).toHaveBeenCalledOnce();
  expect(hints).toEqual([]);
});

test("a choice counts from the next press, and an unknown one changes nothing", () => {
  press();
  key.choose("twice");
  for (let at = 0; at < 1500; at += 100) {
    wait(100);
    repeat();
  }
  expect(hints).toEqual(["hold", "release"]);
  key.cancel();
  for (const value of ["always", null, 1, undefined]) key.choose(value);
  press();
  expect(hints).toEqual(["hold", "release", null, "twice"]);
});

test("if the person stays in the app, the next press begins from nothing", () => {
  press();
  wait(100);
  press();
  wait(100);
  repeat();
  expect(hints).toEqual(["hold", null]);
  press();
  expect(quit).toHaveBeenCalledOnce();
  expect(hints).toEqual(["hold", null, "hold"]);
});

describe("an attempt ends and nothing quits", () => {
  test.each([
    ["another key is pressed", () => key.takes({ ...plain, key: "a", code: "KeyA" })],
    ["another shortcut is pressed", () => press({ key: "w", code: "KeyW" })],
    ["the window loses the focus", () => key.cancel()],
  ])("when %s", (_name, end) => {
    press();
    expect(end()).toBeFalsy();
    expect(hints).toEqual(["hold", null]);
    wait(100);
    press();
    expect(quit).not.toHaveBeenCalled();
    key.cancel();

    hold(2000);
    end();
    expect(hints.slice(-2)).toEqual(["release", null]);
    for (let at = 0; at < 3000; at += 100) {
      wait(100);
      repeat();
    }
    wait(60_000);
    expect(quit).not.toHaveBeenCalled();
  });

  test("but not when a modifier alone is pressed or a key is let go", () => {
    press();
    for (const name of ["Control", "Shift", "Alt", "Meta"])
      expect(press({ key: name, code: `${name}Left` })).toBe(false);
    expect(key.takes({ ...ctrlQ, type: "keyUp" })).toBe(false);
    expect(hints).toEqual(["hold"]);
    wait(200);
    press();
    expect(quit).toHaveBeenCalledOnce();
  });
});

test("repeats without a press are kept from the page and do nothing", () => {
  for (let at = 0; at < 3000; at += 100) {
    wait(100);
    expect(repeat()).toBe(true);
  }
  expect(repeat({ control: false })).toBe(true);
  wait(60_000);
  expect(hints).toEqual([]);
  expect(quit).not.toHaveBeenCalled();
});

describe("Control is let go first", () => {
  test("the repeats of Q type nothing and do not make the hold longer", () => {
    hold(1100);
    for (let at = 0; at < 1000; at += 100) {
      wait(100);
      expect(repeat({ control: false })).toBe(true);
    }
    wait(100);
    expect(repeat()).toBe(true);
    wait(60_000);
    expect(hints).toEqual(["hold", null]);
    expect(quit).not.toHaveBeenCalled();
    expect(press({ control: false })).toBe(false);
    expect(repeat({ control: false })).toBe(false);
  });

  test("after a full hold they only delay the quitting", () => {
    hold(1300);
    for (let at = 0; at < 1000; at += 100) {
      wait(100);
      expect(repeat({ control: false })).toBe(true);
    }
    expect(quit).not.toHaveBeenCalled();
    wait(300);
    expect(quit).toHaveBeenCalledOnce();
  });
});

test.each<[string, Partial<Input>]>([
  ["a capital Q", { key: "Q" }],
  ["the place of Q on a layout without Latin letters", { key: "й" }],
  ["a Q in another place", { code: "KeyA" }],
])("Control and %s quit", (_name, input) => {
  expect(press(input)).toBe(true);
  expect(hints).toEqual(["hold"]);
});

test.each<[string, Partial<Input>]>([
  ["Q alone", { control: false }],
  ["Ctrl+Shift+Q", { key: "Q", shift: true }],
  ["Ctrl+Alt+Q", { alt: true }],
  ["Meta+Q", { control: false, meta: true }],
  ["the place of Q on a layout with another letter there", { key: "a" }],
])("%s is left alone", (_name, input) => {
  expect(press(input)).toBe(false);
  expect(repeat(input)).toBe(false);
  expect(hints).toEqual([]);
});

test("every page of the app gives up the key, and a window that loses the focus ends the attempt", () => {
  const app = new EventEmitter();
  watchQuitKey(app, key);
  const pages = [new EventEmitter(), new EventEmitter()];
  for (const page of pages) app.emit("web-contents-created", {}, page);
  const send = (page: EventEmitter, input: Input) => {
    const preventDefault = vi.fn();
    page.emit("before-input-event", { preventDefault }, input);
    return preventDefault.mock.calls.length;
  };
  expect(send(pages[0]!, ctrlQ)).toBe(1);
  expect(send(pages[0]!, { ...plain, key: "a", code: "KeyA" })).toBe(0);
  expect(hints).toEqual(["hold", null]);
  send(pages[0]!, ctrlQ);
  app.emit("browser-window-blur");
  expect(hints).toEqual(["hold", null, "hold", null]);
  send(pages[0]!, ctrlQ);
  wait(200);
  send(pages[1]!, ctrlQ);
  expect(quit).toHaveBeenCalledOnce();
});

test("only the window's own page chooses", () => {
  const ipc = { on: vi.fn() };
  const webContents = { mainFrame: {}, isDestroyed: () => false, send: vi.fn() };
  let isDestroyed = false;
  installQuitKeyBridge(ipc, { webContents, isDestroyed: () => isDestroyed }, key);
  const [channel, listener] = ipc.on.mock.calls[0]!;
  expect(channel).toBe(quitKeyChannels.set);
  const choose = (from: object, value: unknown) =>
    listener({ sender: webContents, senderFrame: webContents.mainFrame, ...from }, value);
  const wordsNow = () => {
    key.cancel();
    press();
    return hints.at(-1);
  };
  choose({ senderFrame: {} }, "twice");
  choose({ sender: {} }, "twice");
  expect(wordsNow()).toBe("hold");
  choose({}, "twice");
  expect(wordsNow()).toBe("twice");
  choose({}, "never");
  expect(wordsNow()).toBe("twice");
  isDestroyed = true;
  choose({}, "hold");
  expect(wordsNow()).toBe("twice");
});
