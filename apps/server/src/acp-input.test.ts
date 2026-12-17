import { constants } from "node:fs";
import { resolve } from "node:path";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { maxMessageLength, maxPathLength } from "@whaleshark/protocol";
import type { AdapterAttachment } from "./adapter.ts";
import { acpInput } from "./acp-input.ts";
import { conversationHooks as hooks } from "./test-acp-hooks.ts";

const files = vi.hoisted(() => ({
  realpath: vi.fn(async (path: string) => path),
  open: vi.fn(),
}));
vi.mock("node:fs/promises", async (original) => ({
  ...(await original<typeof import("node:fs/promises")>()),
  ...files,
}));

const file: AdapterAttachment = {
  name: "a",
  path: resolve("a"),
  kind: "file",
  size: 3,
  mediaType: null,
};
const image: AdapterAttachment = { ...file, kind: "image", mediaType: "image/png" };
function handle(size: number, regular = true) {
  const opened = {
    stat: async () => ({ size, isFile: () => regular }),
    read: vi.fn().mockResolvedValue({ bytesRead: 0 }),
    close: vi.fn(async () => {}),
  };
  files.open.mockResolvedValue(opened);
  return opened;
}
const send = (attachment: AdapterAttachment, options = hooks) =>
  acpInput(options, { image: true }, "a1", () => 1, "", [attachment]);

beforeEach(() => {
  vi.clearAllMocks();
});

test("attachment metadata must be valid before looking up any path", async () => {
  const invalid: AdapterAttachment[] = [
    { ...file, path: "relative" },
    { ...file, path: file.path.padEnd(maxPathLength + 1, "x") },
    { ...file, name: "" },
    { ...file, size: -1 },
    { ...file, size: 0.5 },
    { ...file, mediaType: "image/png" },
    { ...image, mediaType: null },
    { ...image, mediaType: "image/invalid" as AdapterAttachment["mediaType"] },
  ];
  for (const attachment of invalid) {
    await expect(send(attachment)).rejects.toThrow(/attachment/);
    expect(files.realpath).not.toHaveBeenCalled();
  }
  await expect(send(image, { ...hooks, images: false })).rejects.toThrow(/cannot take images/);
  await expect(send(file, { ...hooks, files: false })).rejects.toThrow(/attachment/);
  expect(files.realpath).not.toHaveBeenCalled();
  handle(3);
  expect((await send({ ...file, path: file.path.padEnd(maxPathLength, "a") })).prompt).toHaveLength(
    1,
  );
  handle(0);
  expect((await send({ ...file, size: 0 })).prompt).toHaveLength(1);
});

test("text is counted in code points at the message limit", async () => {
  const sendText = (text: string) => acpInput(hooks, { image: true }, "a1", () => 1, text, []);
  const full = "🦈".repeat(maxMessageLength);
  expect((await sendText(full)).prompt).toEqual([{ type: "text", text: full }]);
  await expect(sendText("x".repeat(maxMessageLength + 1))).rejects.toThrow();
});

test("a handle with the promised size must still be a regular file opened without following links", async () => {
  const opened = handle(3, false);
  await expect(send(file)).rejects.toThrow(/attachment/);
  expect(files.open).toHaveBeenCalledWith(
    file.path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  expect(opened.close).toHaveBeenCalledOnce();
  expect(opened.read).not.toHaveBeenCalled();
});

test("one pass over an image handles short reads and checks one byte beyond the declared size", async () => {
  const opened = handle(3);
  opened.read.mockResolvedValueOnce({ bytesRead: 1 }).mockResolvedValueOnce({ bytesRead: 2 });
  expect((await send(image)).prompt).toEqual([
    { type: "image", mimeType: "image/png", data: "AAAA" },
  ]);
  expect(files.open).toHaveBeenCalledOnce();
  expect(opened.read.mock.calls.map((call) => call.slice(1))).toEqual([
    [0, 4, null],
    [1, 3, null],
    [3, 1, null],
  ]);
  expect(opened.close).toHaveBeenCalledOnce();
});
test("a recording goes as an audio block only when the agent said its prompts take audio", async () => {
  const recording: AdapterAttachment = { ...file, kind: "audio", mediaType: "audio/wav" };
  await expect(send(recording)).rejects.toThrow(/cannot take recordings/);
  expect(files.realpath).not.toHaveBeenCalled();
  handle(3).read.mockResolvedValueOnce({ bytesRead: 3 });
  const hearing = await acpInput(hooks, { image: false, audio: true }, "a1", () => 1, "", [
    recording,
  ]);
  expect(hearing.prompt).toEqual([{ type: "audio", mimeType: "audio/wav", data: "AAAA" }]);
});

test.each([2, 4])(
  "a three-byte image changed to %i bytes after opening is refused",
  async (size) => {
    const opened = handle(3);
    opened.read.mockResolvedValueOnce({ bytesRead: size });
    await expect(send(image)).rejects.toThrow(/attachment/);
    expect(opened.close).toHaveBeenCalledOnce();
  },
);
