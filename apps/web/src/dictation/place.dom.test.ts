import { expect, test } from "vite-plus/test";
import { createMockDictationSource } from "./mock-source";
import { speechTarget, type SpeechMachine } from "./place";

const server = "11111111-1111-4111-8111-111111111111";

test("dictation runs on the chosen computer by whichever way is connected, and never on a copy", () => {
  const machine = (id: string, serverId?: string, on = true): SpeechMachine => ({
    id,
    name: id,
    local: false,
    active: true,
    ...(serverId && { serverId }),
    ...(on && { source: createMockDictationSource({ ticker: () => () => {} }) }),
  });
  const target = (...machines: SpeechMachine[]) =>
    speechTarget(server, machines, "session", () => {});
  expect(target(machine("a", server, false), machine("b", server))).toMatchObject({
    ok: true,
    machine: "b",
  });
  expect(target(machine("a", server, false), machine("copy"))).toMatchObject({ ok: false });
});
