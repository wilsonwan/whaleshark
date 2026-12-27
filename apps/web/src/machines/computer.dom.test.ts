import { expect, test } from "vite-plus/test";
import { draftFor, mostSavedCharacters } from "../composer";
import { readSavedSetting, writeSavedSetting } from "../saved-settings";
import { getCommitDraft, setCommitDraft } from "../git";
import { fakeMachines, forgeId, anvilId, localSummary, sshSummary } from "../test/machines";
import { computerOf, connectionTo, oncePerComputer } from "./computer";
import { createMachinesStore } from "./store";

const server = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";
const local = (serverId?: string) => localSummary(undefined, { serverId });
const forge = (serverId?: string) => sshSummary(forgeId, "Forge", undefined, { serverId });
const anvil = (serverId?: string) => sshSummary(anvilId, "Anvil", undefined, { serverId });

function follow(...first: ReturnType<typeof local>[]) {
  const machines = fakeMachines(first);
  const store = createMachinesStore(machines.part);
  store.start();
  machines.set(first);
  return machines;
}

test("an unfinished commit does not follow a saved connection to a different server", () => {
  const machines = follow(forge(server));
  const id = forgeId + "/a";
  setCommitDraft(id, "Work for the original server");
  machines.set([forge(other)]);
  expect(getCommitDraft(id)).toBe("");
});

test("an interrupted recording stays with its draft across disconnect, and only its name after server replacement", () => {
  const connected = { ...forge(server), route: 1 };
  const machines = follow(connected);
  const controller = new AbortController();
  const clip = { id: "recording", wav: new Uint8Array([1, 2]), durationMs: 1000, levels: [1] };
  const file = { name: "Recording.wav", size: clip.wav.length, kind: "audio" } as const;
  const draft = () => draftFor("a", forgeId);
  const reconnect = { ...connected, route: 2 };
  draft().update({ chips: [{ state: "uploading", file, clip, controller }] });
  machines.set([{ ...reconnect, active: false }]);
  expect(controller.signal.aborted).toBe(true);
  machines.set([reconnect]);
  expect(draft().read().chips).toEqual([expect.objectContaining({ state: "failed", clip })]);
  expect(draftFor("a", anvilId).read().chips).toEqual([]);
  expect(draftFor("b", forgeId).read().chips).toEqual([]);
  machines.set([{ ...reconnect, serverId: other }]);
  expect(draft().read().chips).toEqual([
    { state: "failed", file, message: expect.stringContaining("Upload interrupted") },
  ]);
  draft().update({ chips: [{ state: "failed", file, clip, message: "Interrupted" }] });
  machines.set([]);
  expect(draft().read().chips).toEqual([]);
});

test.each([5001, mostSavedCharacters + 1])(
  "an upload interrupted away from the composer keeps all %i pasted characters on reconnect",
  (size) => {
    const connected = { ...forge(server), route: 1 };
    const machines = follow(connected);
    const controller = new AbortController();
    const text = "x".repeat(size);
    const file = { name: "Pasted text.txt", size, kind: "file" } as const;
    const paste = { id: "paste", text, lines: 1, start: 4, end: 4, into: "See here" };
    const draft = () => draftFor("a", forgeId);
    draft().update({ text: paste.into, chips: [{ state: "uploading", file, paste, controller }] });
    const reconnect = { ...connected, route: 2 };
    machines.set([{ ...reconnect, active: false }]);
    expect(controller.signal.aborted).toBe(true);
    machines.set([reconnect]);
    const back = draft().read();
    expect(back.text).toBe("See here");
    expect(back.chips).toHaveLength(1);
    expect(back.chips[0]?.state).toBe("failed");
    expect(back.chips[0]?.paste).toEqual(paste);
  },
);

const stored = (key: string) => localStorage.getItem("whaleshark.setting." + key);

test("choices for a connection move to its server's id when that becomes known", () => {
  localStorage.setItem(
    `whaleshark.setting.dictation.provider/${forgeId}`,
    '{"value":"newer","at":1}',
  );
  writeSavedSetting("dictation.computer", forgeId);
  writeSavedSetting("readAloud.from", "local");
  writeSavedSetting("dictation.cloud", true, forgeId);
  writeSavedSetting("dictation.cloud", true, anvilId);
  const machines = follow(local(), forge(), anvil());
  expect(readSavedSetting("dictation.computer")).toBe(forgeId);
  machines.set([local(other), forge(server), anvil()]);
  expect(readSavedSetting("dictation.computer")).toBe(server);
  expect(readSavedSetting("readAloud.from")).toBe(other);
  expect(readSavedSetting("dictation.cloud", server)).toBe(true);
  expect(stored(`dictation.cloud/${forgeId}`)).toBeNull();
  expect(stored(`dictation.provider/${server}`)).toBe('{"value":"newer","at":1}');
  expect(readSavedSetting("dictation.cloud", anvilId)).toBe(true);
});

test("a voice of the device is no computer, and an unchosen voice stays unchosen", () => {
  const machines = follow(local());
  machines.set([local(server)]);
  expect(stored("readAloud.from")).toBeNull();
  writeSavedSetting("readAloud.from", "device");
  follow(local(server));
  expect(readSavedSetting("readAloud.from")).toBe("device");
});

test("a choice an earlier version wrote since replaces the one under the server's id", () => {
  writeSavedSetting("dictation.cloud", false, server);
  writeSavedSetting("dictation.cloud", true, forgeId);
  follow(forge(server));
  expect(readSavedSetting("dictation.cloud", server)).toBe(true);
});

test("choices follow a server that was replaced, unless another connection still reaches the old one", () => {
  writeSavedSetting("dictation.computer", server);
  const machines = follow(forge(server), anvil(server));
  machines.set([forge(other), anvil(server)]);
  expect(readSavedSetting("dictation.computer")).toBe(server);
  machines.set([forge(other), anvil(other)]);
  expect(readSavedSetting("dictation.computer")).toBe(other);
});

test("a computer reached in two ways is offered once, and found where it can be used", () => {
  const rows = [forge(server), anvil(server), local()];
  const isAnvil = ({ id }: { id: string }) => id === anvilId;
  expect(oncePerComputer(rows, () => false).map(({ id }) => id)).toEqual([forgeId, "local"]);
  expect(oncePerComputer(rows, isAnvil).map(({ id }) => id)).toEqual([anvilId, "local"]);
  expect(connectionTo(server, rows, isAnvil)?.id).toBe(anvilId);
  expect(connectionTo("local", rows, () => false)?.id).toBe("local");
  expect(connectionTo(other, rows, () => true)).toBeUndefined();
  expect(rows.map(computerOf)).toEqual([server, server, "local"]);
});
