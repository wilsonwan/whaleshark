import { execFileSync } from "node:child_process";
import { describe, expect, test } from "vite-plus/test";
import {
  actionCommand,
  canBeTyped,
  checkInstalled,
  checkOpened,
  logCommand,
  openCommand,
  readPhoto,
} from "./android-actions.ts";

const size = { width: 1080, height: 2400 };

/** What each command gets, one line for each, from a real shell. */
function run(command: string, more = ""): string[] {
  const tool = (name: string) => `${name}() { printf '${name}'; printf '|%s' "$@"; echo; }`;
  const script = [tool("input"), tool("am"), tool("logcat"), "sleep() { :; }", more, command];
  return execFileSync("sh", ["-c", script.join("\n")], { encoding: "utf8" })
    .trim()
    .split("\n");
}

describe("an action on an Android device", () => {
  test("goes to a pixel that is on the screen", () => {
    expect(run(actionCommand({ type: "tap", x: 0.5, y: 1 }, size))).toEqual(["input|tap|540|2399"]);
    expect(run(actionCommand({ type: "hold", x: 0, y: 0.25 }, size))).toEqual([
      "input|swipe|0|600|0|600|800",
    ]);
    const swipe = { type: "swipe", from: { x: 0.5, y: 0.75 }, to: { x: 0.5, y: 0.25 } } as const;
    expect(run(actionCommand(swipe, size))).toEqual(["input|swipe|540|1800|540|600|300"]);
    expect(run(actionCommand({ type: "key", key: "back" }, size))).toEqual(["input|keyevent|4"]);
  });

  test("types what is written, whatever it means to a shell", () => {
    const type = (text: string) =>
      run(actionCommand({ type: "text", text, replaces: false }, size));
    expect(type(`it's "a" $HOME; b & c`)).toEqual([`input|text|it's%s"a"%s$HOME;%sb%s&%sc`]);
    expect(type("100%s")).toEqual(["input|text|100%", "input|text|s"]);
    expect(
      run(actionCommand({ type: "text", text: "2", replaces: true, at: { x: 0, y: 0 } }, size)),
    ).toEqual([
      "input|tap|0|0",
      "input|keycombination|113|29",
      "input|keyevent|67",
      "input|text|2",
    ]);
  });

  test("leaves other letters and long texts to be pasted", () => {
    expect([canBeTyped("Oat milk"), canBeTyped("Grüße"), canBeTyped("a\nb")]).toEqual([
      true,
      false,
      false,
    ]);
    expect(canBeTyped("a".repeat(301))).toBe(false);
    const command = actionCommand({ type: "text", text: "Grüße", replaces: true }, size);
    expect(run(command)).toEqual(["input|keycombination|113|29", "input|keyevent|67"]);
  });
});

describe("opening an app", () => {
  const cmd = (answer: string) => `cmd() { echo priority=0; echo '${answer}'; }`;
  const app = "com.example.app";

  test("starts its first screen, or a link in it", () => {
    const open = openCommand({ app, isFresh: true });
    expect(run(open, cmd(`${app}/.Main`))).toEqual([`am|start|-W|-S|-n|${app}/.Main`]);
    expect(run(open, cmd("No activity found"))).toEqual(["Error: no launcher"]);
    expect(
      run(openCommand({ app, link: "https://example.com/?a='1'&b=2", isFresh: false })),
    ).toEqual([
      `am|start|-W|-a|android.intent.action.VIEW|-d|https://example.com/?a='1'&b=2|-p|${app}`,
    ]);
  });

  test("takes only names of apps, and says when there is none", () => {
    for (const name of ["app; reboot", "$(reboot)", "app"])
      expect(() => openCommand({ app: name, isFresh: false })).toThrow("package name");
    expect(() => openCommand({ isFresh: false })).toThrow("Give an app or a link");
    checkOpened("Starting: Intent\nStatus: ok\n", { app, isFresh: false });
    expect(() => checkOpened("Error: no launcher\n", { app, isFresh: false })).toThrow(app);
    expect(() =>
      checkOpened("Error: Activity not started", { link: "a:b", isFresh: false }),
    ).toThrow("No app on the device opens this link");
  });
});

test("why an app was not installed is said in words", () => {
  checkInstalled("Success\n");
  expect(() => checkInstalled("Failure [INSTALL_FAILED_UPDATE_INCOMPATIBLE: signatures]")).toThrow(
    "another signature",
  );
  expect(() => checkInstalled("Failure [INSTALL_FAILED_NEW_THING: x]")).toThrow(
    "The device did not install the app. (INSTALL_FAILED_NEW_THING)",
  );
  expect(() => checkInstalled("")).toThrow("The device did not install the app.");
});

describe("the log", () => {
  const list =
    "cmd() { echo package:com.example.app2 uid:10111; echo package:com.example.app uid:10222; }";

  test("is that of everything, or of one app by its number", () => {
    expect(run(logCommand({ lines: 20, hasOnlyProblems: true }))).toEqual([
      "logcat|-d|-v|time|*:W",
    ]);
    const wish = logCommand({ lines: 5, app: "com.example.app", hasOnlyProblems: false });
    expect(run(wish, list)).toEqual(["logcat|-d|-v|time|--uid=10222"]);
    expect(run(wish, "cmd() { :; }")).toEqual(["whaleshark: no such app"]);
  });

  test("has the newest of the lines that are wanted", () => {
    const printed = "logcat() { printf 'one\\ntwo\\nthree\\n'; }";
    const last = logCommand({ lines: 2, hasOnlyProblems: true });
    expect(run(last, printed)).toEqual(["two", "three"]);
    const ofApp = logCommand({ lines: 1, app: "com.example.app", hasOnlyProblems: true });
    expect(run(ofApp, `${printed}\n${list}`)).toEqual(["three"]);
  });
});

test("a picture is read with the numbers in front of it, of which older devices have three", () => {
  const pixels = Buffer.from([1, 2, 3, 255, 4, 5, 6, 255]);
  const head = Buffer.alloc(16);
  head.writeUInt32LE(2, 0);
  head.writeUInt32LE(1, 4);
  const made = { width: 2, height: 1, pixels };
  expect(readPhoto(Buffer.concat([head, pixels]))).toEqual(made);
  expect(readPhoto(Buffer.concat([head.subarray(0, 12), pixels]))).toEqual(made);
  expect(() => readPhoto(Buffer.from("no picture"))).toThrow("The device gave no picture");
  expect(() => readPhoto(Buffer.concat([head, pixels, pixels]))).toThrow("no picture");
});
