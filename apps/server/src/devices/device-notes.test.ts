import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, onTestFinished, test } from "vite-plus/test";
import { DeviceNotes } from "./device-notes.ts";

test("the notes about emulators are kept, and what cannot be read counts as nothing", () => {
  const folder = mkdtempSync(join(tmpdir(), "ws-device-notes-"));
  onTestFinished(() => rmSync(folder, { recursive: true }));
  const logs: string[] = [];
  const notes = () => new DeviceNotes(folder, (line) => logs.push(line));
  expect(notes().values).toEqual({ atOnce: 1 });
  notes().set({ atOnce: 2 });
  notes().set({ hostCrash: { pausedUntil: 7 } });
  expect(notes().values).toEqual({ atOnce: 2, hostCrash: { pausedUntil: 7 } });
  writeFileSync(join(folder, "devices.json"), '{"atOnce":9,"hostCrash":"magic"}');
  expect(notes().values).toEqual({ atOnce: 1 });
  expect(logs).toEqual([]);
  writeFileSync(join(folder, "devices.json"), "{");
  expect(notes().values).toEqual({ atOnce: 1 });
  expect(logs).toHaveLength(1);
});
