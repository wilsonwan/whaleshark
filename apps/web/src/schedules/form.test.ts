import { scheduleMethods } from "@whaleshark/protocol";
import { expect, test } from "vite-plus/test";
import { changes, check, localZone, preserve, validate, type Definition, type Time } from "./form";
import { sample } from "./fixtures";
const { name, prompt, target, enabled, trigger } = sample;
const definition = { name, prompt, target, enabled, trigger };
const checked = (patch: Partial<Definition>) => validate({ ...definition, ...patch });
const time = (time: Time) =>
  validate({ ...definition, trigger: { kind: "time", time } }, undefined, 0);
test("code points, whitespace, controls and malformed scripts", () => {
  expect(
    checked({ name: "🐋".repeat(60), prompt: "🐋".repeat(8000), script: "🐋".repeat(16384) }),
  ).toBeUndefined();
  for (const name of ["", "🐋".repeat(61), "A\u0080", "\t"])
    expect(checked({ name })).toMatch(/Name/);
  for (const prompt of ["", " \r\n", "🐋".repeat(8001)])
    expect(checked({ prompt })).toMatch(/Prompt/);
  for (const script of ["", "a\0", "\ud800", "\udc00", "🐋".repeat(16385)])
    expect(checked({ script })).toMatch(/script/);
  expect(checked({ script: "\r\t" })).toBeUndefined();
});
test("once and interval bounds are inclusive", () => {
  for (const at of [60000, 366 * 86400000]) expect(time({ kind: "once", at })).toBeUndefined();
  for (const at of [59999, 366 * 86400000 + 1, NaN])
    expect(time({ kind: "once", at })).toBeTruthy();
  for (const minutes of [15, 10080]) expect(time({ kind: "every", minutes })).toBeUndefined();
  for (const minutes of [14, 15.5, 10081]) expect(time({ kind: "every", minutes })).toBeTruthy();
});
test("daily checks the entire week, zone and count", () => {
  const daily = trigger.time;
  if (daily.kind !== "daily") throw Error();
  const times = Array.from({ length: 24 }, (_, n) => String(n).padStart(2, "0") + ":00");
  expect(time({ ...daily, times, zone: localZone() })).toBeUndefined();
  expect(time({ ...daily, days: ["sun", "mon"], times: ["23:45", "00:00"] })).toBeUndefined();
  for (const patch of [
    { times: [] },
    { times: [...times, "00:30"] },
    { times: ["7:00"] },
    { times: ["23:46", "00:00"], days: ["sun", "mon"] },
    { times: ["23:59", "00:00"], days: ["mon", "tue"] },
    { times: ["00:00", "00:00"] },
    { days: [] },
    { days: ["mon", "mon"] },
    { zone: "No/Zone" },
    { zone: "" },
    { zone: "X".repeat(65) },
  ] as Partial<typeof daily>[])
    expect(time({ ...daily, ...patch })).toBeTruthy();
});
test("omit normalized multiline text, keep deliberate changes and remove explicitly", () => {
  const script = sample.check!.script;
  const value = {
    ...definition,
    prompt: preserve("Check\nchanges", prompt),
    script: preserve(script.replace("\r\n", "\n"), script),
  };
  expect(changes(value, sample)).toEqual({});
  expect(changes({ ...value, name: "Different", script: "new" }, sample)).toEqual({
    name: "Different",
    script: "new",
  });
  expect(changes(definition, sample)).toEqual({ script: null });
});
test("thinking needs a model and worktrees never take a fixed branch", () => {
  const start = { kind: "new" as const, project: "p", agent: "fake" };
  const base = { kind: "current" as const };
  expect(checked({ target: { ...start, thinkingLevel: "high" } })).toBeTruthy();
  expect(
    checked({ target: { ...start, worktree: { base, hint: "🐋".repeat(500) } } }),
  ).toBeUndefined();
  expect(
    checked({ target: { ...start, worktree: { base, hint: "🐋".repeat(501) } } }),
  ).toBeTruthy();
  const worktree = { base, branch: "fixed" };
  expect(
    scheduleMethods["schedules.create"].params.safeParse({
      ...definition,
      target: { ...start, worktree },
    }).success,
  ).toBe(false);
});
test("each problem names the field it belongs to", () => {
  expect(check({ ...definition, name: "" })?.field).toBe("name");
  expect(check({ ...definition, prompt: " " })?.field).toBe("prompt");
  expect(check({ ...definition, script: "" })?.field).toBe("script");
  expect(
    check({ ...definition, trigger: { kind: "time", time: { kind: "every", minutes: 5 } } })?.field,
  ).toBe("when");
});
