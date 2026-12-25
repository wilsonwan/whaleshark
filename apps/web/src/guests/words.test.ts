import { expect, test } from "vite-plus/test";
import { connectedState } from "../test/server";
import { spokenName } from "./words";

const status = { source: "server", state: connectedState(1), live: true, tooOld: false } as const;

test("calls the computer of the app by its own name, and others as the person does", () => {
  const own = { ...status, machine: "mars", hostName: "mars.example" };
  expect(spokenName("This computer", own)).toBe("mars.example");
  expect(spokenName("This computer", { ...status, machine: "mars" })).toBe("mars");
  expect(spokenName("This computer", { ...status, machine: null })).toBe("this computer");
  expect(spokenName("This computer", undefined)).toBe("this computer");
  expect(spokenName("Shelf", own)).toBe("Shelf");
});
