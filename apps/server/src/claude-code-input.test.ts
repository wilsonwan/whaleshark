import type { SDKUserMessage } from "@anthropic-ai/claude-agent-sdk";
import { describe, expect, test, vi } from "vite-plus/test";
import type { AdapterAttachment } from "./adapter.ts";
import { userContent, UserMessages } from "./claude-code-input.ts";

const files: Record<string, Uint8Array> = {
  "/data/attachments/a/shot.png": Uint8Array.from([137, 80, 78, 71, 1, 2, 3]),
  "/data/attachments/b/photo.jpg": Uint8Array.from([255, 216, 255, 9]),
};

const read = async (path: string) => {
  const bytes = files[path];
  if (bytes === undefined) throw new Error(`No file at ${path}`);
  return bytes;
};

const image = (name: string, path: string, mediaType: "image/png" | "image/jpeg") =>
  ({ kind: "image", name, mediaType, size: 7, path }) satisfies AdapterAttachment;

const file = (name: string, path: string) =>
  ({ kind: "file", name, mediaType: null, size: 10, path }) satisfies AdapterAttachment;

const base64 = (path: string) => Buffer.from(files[path] as Uint8Array).toString("base64");

describe("userContent", () => {
  test("text alone goes as typed, a mention in quotes included", async () => {
    const text = 'Read @"notes with space.md" and @src/a.ts, then say "done".';
    expect(await userContent(text, [], read)).toBe(text);
  });

  test("images become blocks after the text, with their media types, and files become lines of the text", async () => {
    const attachments = [
      image("shot.png", "/data/attachments/a/shot.png", "image/png"),
      file("notes.txt", "/data/attachments/c/notes.txt"),
      image("photo.jpg", "/data/attachments/b/photo.jpg", "image/jpeg"),
      file("plan.md", "/data/attachments/d/plan.md"),
    ];
    expect(await userContent("Look at these", attachments, read)).toEqual([
      {
        type: "text",
        text: "Look at these\nAttached file: /data/attachments/c/notes.txt\nAttached file: /data/attachments/d/plan.md",
      },
      {
        type: "image",
        source: {
          type: "base64",
          media_type: "image/png",
          data: base64("/data/attachments/a/shot.png"),
        },
      },
      {
        type: "image",
        source: {
          type: "base64",
          media_type: "image/jpeg",
          data: base64("/data/attachments/b/photo.jpg"),
        },
      },
    ]);
  });

  test("a file line names the stored path, never the attachment's name", async () => {
    const attachments = [file("../../etc/passwd", "/data/attachments/c/notes.txt")];
    expect(await userContent("", attachments, read)).toBe(
      "Attached file: /data/attachments/c/notes.txt",
    );
  });

  test("with empty text, only the lines and the blocks go", async () => {
    expect(
      await userContent(
        "",
        [
          file("notes.txt", "/data/attachments/c/notes.txt"),
          image("shot.png", "/data/attachments/a/shot.png", "image/png"),
        ],
        read,
      ),
    ).toEqual([
      { type: "text", text: "Attached file: /data/attachments/c/notes.txt" },
      {
        type: "image",
        source: {
          type: "base64",
          media_type: "image/png",
          data: base64("/data/attachments/a/shot.png"),
        },
      },
    ]);
    expect(
      await userContent("", [image("shot.png", "/data/attachments/a/shot.png", "image/png")], read),
    ).toEqual([
      {
        type: "image",
        source: {
          type: "base64",
          media_type: "image/png",
          data: base64("/data/attachments/a/shot.png"),
        },
      },
    ]);
  });

  test("an image is encoded from the bytes read, part of a larger buffer or not, with no copy of them", async () => {
    const whole = Uint8Array.from([9, 9, 1, 2, 3, 9]);
    const from = vi.spyOn(Buffer, "from");
    const content = await userContent("", [image("part.png", "/part.png", "image/png")], async () =>
      whole.subarray(2, 5),
    );
    const copied = from.mock.calls.some(([source]) => ArrayBuffer.isView(source));
    from.mockRestore();
    expect(content).toMatchObject([{ source: { data: "AQID" } }]);
    expect(copied).toBe(false);
  });

  test("an image that cannot be read rejects", async () => {
    await expect(
      userContent("x", [image("gone.png", "/data/attachments/z/gone.png", "image/png")], read),
    ).rejects.toThrow("No file at /data/attachments/z/gone.png");
  });
});

const message = (text: string): SDKUserMessage => ({
  type: "user",
  message: { role: "user", content: text },
  parent_tool_use_id: null,
});

describe("UserMessages", () => {
  test("a message is held until it is pulled, and let go then", async () => {
    const messages = new UserMessages();
    const iterator = messages[Symbol.asyncIterator]();
    const content = await userContent(
      "",
      [image("shot.png", "/data/attachments/a/shot.png", "image/png")],
      read,
    );
    messages.push({ ...message(""), message: { role: "user", content } });
    messages.push(message("second"));
    expect(messages.held).toBe(2);
    expect((await iterator.next()).value?.message.content).toEqual(content);
    expect(messages.held).toBe(1);
    expect((await iterator.next()).value?.message.content).toBe("second");
    expect(messages.held).toBe(0);
  });

  test("a message pushed while the SDK waits goes straight to it, and nothing is held", async () => {
    const messages = new UserMessages();
    const next = messages[Symbol.asyncIterator]().next();
    messages.push(message("now"));
    expect(messages.held).toBe(0);
    expect((await next).value?.message.content).toBe("now");
  });

  test("once ended, what was held is let go, the SDK is told it is done, and a push is ignored", async () => {
    const messages = new UserMessages();
    messages.push(message("never pulled"));
    messages.end();
    messages.push(message("too late"));
    expect(messages.held).toBe(0);
    expect(await messages[Symbol.asyncIterator]().next()).toEqual({
      done: true,
      value: undefined,
    });
  });
});
