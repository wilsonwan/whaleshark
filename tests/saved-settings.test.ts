import type { DesktopServer, ServerState } from "../apps/web/src/desktop";
import { until } from "./desktop-support";
import { expect, test } from "vite-plus/test";
import { app, computer, has, startNamed, stop, useNamedServers } from "./named-servers";

useNamedServers();

const tenYears = 3650 * 24 * 60 * 60 * 1000;

test("a server that was off and an app that was offline catch up, and the last change wins", async () => {
  const two = await startNamed("two");
  await startNamed("one");
  const desk = app();
  const laptop = app(1000);
  desk.connect("one");
  desk.connect("two");
  const leave = laptop.connect("two");
  await Promise.all([desk.inStep("one"), desk.inStep("two"), laptop.inStep("two")]);
  leave();
  await stop(two);
  desk.kept.change("theme", "light");
  laptop.kept.change("sessions.waitForEnd", true);
  laptop.kept.change("font", "inter");
  laptop.kept.change("theme", "dark");
  desk.kept.change("codeFont", "geist-mono");
  await desk.inStep("one");
  await startNamed("two");
  laptop.connect("two");
  for (const one of [desk, laptop]) {
    await has(one, "theme", "dark");
    await has(one, "sessions.waitForEnd", true);
    await has(one, "font", "inter");
    await has(one, "codeFont", "geist-mono");
  }
}, 60_000);

test("no server writes a value into its log", async () => {
  const [one, two] = await Promise.all([startNamed("one"), startNamed("two")]);
  const desk = app();
  desk.connect("one");
  desk.connect("two");
  const [forge, kiln] = [await computer("one"), await computer("two")];
  await Promise.all([desk.inStep("one"), desk.inStep("two")]);
  await forge.change({ branchInstructions: "made-up instruction", scope: "everywhere" });
  await forge.addWord("Madeupword");
  await kiln.has({ branchInstructions: "made-up instruction" });
  await kiln.hasWords(["Madeupword"]);
  for (const server of [one, two])
    expect(server.stderr()).not.toMatch(/made-up instruction|Madeupword/);
}, 60_000);

test.each([
  ["ahead", tenYears],
  ["behind", -tenYears],
])(
  "a clock that is years %s wins nowhere and is named, until it is right",
  async (_, clockOff) => {
    await startNamed("one");
    const desk = app();
    desk.kept.change("theme", "light");
    desk.connect("one");
    await desk.inStep("one");
    const wrong = app(clockOff);
    wrong.kept.change("theme", "dark");
    const leave = wrong.connect("one");
    await until(() => wrong.sync.inStep("one").state === "clock", "the wrong clock");
    leave();
    const fresh = app();
    fresh.connect("one");
    await has(fresh, "theme", "light");
    expect(desk.value("theme")).toBe("light");
  },
  60_000,
);

const without = (server: DesktopServer): DesktopServer => {
  const strip = (state: ServerState): ServerState =>
    state.state === "connected"
      ? { ...state, features: state.features.filter((name) => name !== "saved-settings") }
      : state;
  return {
    ...server,
    getState: async () => strip(await server.getState()),
    onStateChange: (listener) => server.onStateChange((state) => listener(strip(state))),
    request: (method, ...rest) => {
      if (method.startsWith("savedSettings.")) throw new Error("An older server has no such call");
      return server.request(method, ...rest);
    },
  };
};

test("an older server is asked nothing and is named", async () => {
  await startNamed("one");
  const desk = app();
  desk.kept.change("theme", "dark");
  desk.connect("one", without);
  await until(() => desk.sync.inStep("one").state === "old-server", "the older server");
  desk.kept.change("theme", "light");
  expect(desk.sync.inStep("one")).toEqual({ state: "old-server" });
}, 60_000);
