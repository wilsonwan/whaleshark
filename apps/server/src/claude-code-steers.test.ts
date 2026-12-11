import { maxSessionQueue } from "@whaleshark/protocol";
import { describe, expect, test } from "vite-plus/test";
import { HandedSteers, maxEchoedUuids } from "./claude-code-steers.ts";

describe("HandedSteers", () => {
  test("an echoed UUID gives its key once, and untaken counts what is left", () => {
    const steers = new HandedSteers();
    steers.add("u1", "k1");
    steers.add("u2", "k2");
    expect(steers.untaken).toBe(2);
    expect(steers.taken(["first", "u2", "u1"])).toEqual(["k2", "k1"]);
    expect(steers.taken(["u1", "u2"])).toEqual([]);
    expect(steers.untaken).toBe(0);
  });

  test(`no more than ${maxSessionQueue} are held untaken; a taken one makes room`, () => {
    const steers = new HandedSteers();
    for (let index = 0; index < maxSessionQueue; index++) {
      expect(steers.add(`u${index}`, `k${index}`)).toBe(true);
    }
    expect(steers.add("over", "k-over")).toBe(false);
    expect(steers.write("over")).toBe(false);
    expect(steers.taken(["u0"])).toEqual(["k0"]);
    expect(steers.add("next", "k-next")).toBe(true);
    expect(steers.untaken).toBe(maxSessionQueue);
  });

  test(`only the first ${maxEchoedUuids} echoed entries are read, and entries that are not strings are skipped`, () => {
    const steers = new HandedSteers();
    steers.add("late", "k-late");
    steers.add("early", "k-early");
    const echoed: unknown[] = [7, null, "early", ...Array.from({ length: 70 }, (_, i) => `x${i}`)];
    echoed[maxEchoedUuids] = "late";
    expect(steers.taken(echoed)).toEqual(["k-early"]);
    expect(steers.untaken).toBe(1);
  });

  test("a steer not written can be dropped, and then is not written; one written stays", () => {
    const steers = new HandedSteers();
    steers.add("u1", "k1");
    steers.add("u2", "k2");
    expect(steers.write("u1")).toBe(true);
    steers.dropUnwritten();
    expect(steers.write("u2")).toBe(false);
    expect(steers.taken(["u1", "u2"])).toEqual(["k1"]);
  });

  test("a deleted or cleared steer is never reported taken", () => {
    const steers = new HandedSteers();
    steers.add("u1", "k1");
    steers.add("u2", "k2");
    steers.delete("u1");
    expect(steers.untaken).toBe(1);
    steers.clear();
    expect(steers.taken(["u1", "u2"])).toEqual([]);
    expect(steers.untaken).toBe(0);
  });
});
