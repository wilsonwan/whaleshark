import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import {
  maxAttachmentNameLength,
  maxFileBytes,
  maxImageBytes,
  maxMessageAttachmentBytes,
  maxMessageAttachments,
  maxMessageLength,
  type Attachment,
} from "@whaleshark/protocol";
import { expect, test, vi } from "vite-plus/test";
import { expiredAttachmentText, failed, ok, type Outcome } from "../sessions/project-actions";
import {
  agentWith,
  createAgentSource,
  deferred,
  done,
  openSession,
  queueEntry,
  startApp,
} from "../test/agents";
import { renderApp } from "../test/app";
import { session } from "../test/sessions";
import { connectedState } from "../test/server";

const field = () => screen.getByLabelText<HTMLTextAreaElement>("Message");
const button = (name: string) => screen.getByRole("button", { name });
const attach = "Attach files or images";
const note = (name = "notes.txt", type = "text/plain") => new File(["abc"], name, { type });
const drop = (...files: File[]) => fireEvent.drop(field(), { dataTransfer: { files } });
const paste = (...files: File[]) => fireEvent.paste(field(), { clipboardData: { files } });
const stored: Attachment = {
  name: "notes.txt",
  kind: "file",
  size: 3,
  mediaType: null,
  id: "notes",
};
const picture: Attachment = {
  name: "dot.png",
  kind: "image",
  size: 68,
  mediaType: "image/png",
  id: "dot",
};
const start = () => startApp({ sessions: [session("a"), session("b")] });
const chip = (name: RegExp) => screen.findByRole("group", { name });
const enter = () => fireEvent.keyDown(field(), { key: "Enter" });

test("the chooser takes several files, announces readiness, and the server decides the kind", async () => {
  const { source, user } = start();
  const upload = vi
    .spyOn(source, "upload")
    .mockResolvedValueOnce(ok({ ...stored, name: "false.png" }))
    .mockResolvedValueOnce(ok({ ...stored, name: "a\u202eb", id: "second" }));
  await openSession();
  const input = screen.getByLabelText<HTMLInputElement>("Choose files or images");
  const open = vi.spyOn(input, "click");
  await user.click(button(attach));
  expect(open).toHaveBeenCalledOnce();
  expect(input.multiple).toBe(true);
  await user.upload(input, [note("false.png", "image/png"), note("a\u202eb")]);
  await chip(/false.png, 3 bytes, file, ready/);
  const marked = await chip(/a\u202eb, 3 bytes, file, ready/);
  expect(marked.querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
  expect(upload).toHaveBeenCalledTimes(2);
  expect(screen.getByText("Attachment ready").closest('[aria-live="polite"]')).toBeTruthy();
  expect(document.activeElement).toBe(field());
  await user.click(button("Remove false.png"));
  expect(document.activeElement).toBe(field());
  expect(screen.queryByRole("group", { name: /false.png/ })).toBeNull();
  enter();
  expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "", "start", ["second"]);
});

test("a drop waits for the upload, follows its session, and sends the returned id once", async () => {
  const { source, user } = start();
  const reply = deferred<Outcome<Attachment>>();
  const upload = vi.spyOn(source, "upload").mockReturnValue(reply.promise);
  await openSession();
  await user.type(field(), "Hello");
  fireEvent.dragOver(field(), { dataTransfer: { types: ["Files"] } });
  expect(screen.getByText("Drop to attach").parentElement?.className).toContain("border-accent");
  drop(note());
  expect(screen.queryByText("Drop to attach")).toBeNull();
  await chip(/notes.txt, 3 bytes, file, uploading/);
  await waitFor(() => expect(upload).toHaveBeenCalledOnce());
  expect(button("Send").getAttribute("aria-description")).toBe("Waiting for uploads");
  expect(button("Send").hasAttribute("data-disabled")).toBe(true);
  enter();
  fireEvent.keyDown(field(), { key: "Enter", altKey: true });
  expect(source.send).not.toHaveBeenCalled();
  await openSession("b");
  await act(async () => reply.resolve(ok(stored)));
  expect(screen.queryByText("notes.txt")).toBeNull();
  await openSession();
  await chip(/notes.txt.*ready/);
  expect(field().value).toBe("Hello");
  await user.dblClick(button("Send"));
  expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Hello", "start", ["notes"]);
  expect(screen.queryByText("notes.txt")).toBeNull();
  expect(screen.queryByRole("article", { name: "You" })).toBeNull();
});

test("removing a pasted file drops its upload and a late result stays gone", async () => {
  const { source, user } = start();
  const reply = deferred<Outcome<Attachment>>();
  const upload = vi.spyOn(source, "upload").mockReturnValue(reply.promise);
  await openSession();
  paste(note());
  await waitFor(() => expect(upload).toHaveBeenCalledOnce());
  const signal = upload.mock.calls[0]![2];
  button("Remove notes.txt").focus();
  await user.keyboard("{Enter}");
  expect(signal.aborted).toBe(true);
  await act(async () => reply.resolve(ok(stored)));
  expect(screen.queryByText("notes.txt")).toBeNull();
  expect(document.activeElement).toBe(field());
});

test("a failed upload explains itself and blocks Send until removed and attached again", async () => {
  const { source, user } = start();
  const message = "The machine has no room for this attachment.";
  vi.spyOn(source, "upload")
    .mockResolvedValueOnce(failed(message, "storage_full"))
    .mockResolvedValueOnce(ok(stored));
  await openSession();
  await user.type(field(), "Title");
  paste(note());
  const failedChip = await chip(/notes.txt.*failed/);
  expect(document.getElementById(failedChip.getAttribute("aria-describedby")!)?.textContent).toBe(
    message,
  );
  expect(
    screen.getAllByText(message).some((element) => element.closest('[aria-live="polite"]')),
  ).toBe(true);
  await user.hover(within(failedChip).getByRole("img", { name: "Upload failed" }));
  await waitFor(() =>
    expect(screen.getAllByText(message).some((element) => element.closest(".floating-layer"))).toBe(
      true,
    ),
  );
  expect(button("Send").getAttribute("aria-description")).toBe(
    "Remove the attachments that failed",
  );
  expect(button("Send").hasAttribute("data-disabled")).toBe(true);
  enter();
  expect(source.send).not.toHaveBeenCalled();
  await user.click(button("Remove notes.txt"));
  paste(note());
  await chip(/notes.txt.*ready/);
  enter();
  expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Title", "start", ["notes"]);
});

test("no attachment capability hides the button and refuses paste and drop", async () => {
  const { source } = startApp({
    sessions: [session("a")],
    agents: [agentWith("sample-ready", {})],
  });
  const upload = vi.spyOn(source, "upload");
  await openSession();
  expect(screen.queryByRole("button", { name: attach })).toBeNull();
  for (const add of [drop, paste]) {
    add(note());
    expect(screen.getByText("The agent does not take attachments.")).toBeTruthy();
    fireEvent.change(field(), { target: { value: field().value + "x" } });
  }
  expect(upload).not.toHaveBeenCalled();
});

test.each([
  ["files", "image/png", "images"],
  ["images", "text/plain", "files"],
])("an agent taking only %s refuses %s", async (capability, type, kind) => {
  const { source } = startApp({
    sessions: [session("a")],
    agents: [agentWith("sample-ready", { [capability]: true })],
  });
  const upload = vi.spyOn(source, "upload");
  await openSession();
  expect(button(attach)).toBeTruthy();
  drop(note("thing", type));
  expect(screen.getByText(`thing: The agent does not take ${kind}.`)).toBeTruthy();
  expect(upload).not.toHaveBeenCalled();
});

function sized(size: number, name: string, type = "text/plain") {
  const file = note(name, type);
  Object.defineProperty(file, "size", { value: size });
  vi.spyOn(file, "arrayBuffer").mockImplementation(async () => new ArrayBuffer(size));
  return file;
}

test("oversize files, images, names and totals are refused before reading, exact limits upload", async () => {
  const { source } = start();
  const upload = vi
    .spyOn(source, "upload")
    .mockImplementation(async (name, bytes) => ok({ ...stored, name, size: bytes.length }));
  await openSession();
  const refused = [
    sized(maxFileBytes + 1, "huge"),
    sized(maxImageBytes + 1, "picture", "image/png"),
    sized(3, "a".repeat(maxAttachmentNameLength + 1)),
    sized(1, "excess"),
  ];
  const accepted = [
    sized(maxFileBytes, "max"),
    sized(maxFileBytes, "second"),
    sized(maxImageBytes, "image", "image/png"),
    sized(maxMessageAttachmentBytes - 2 * maxFileBytes - maxImageBytes, "last"),
  ];
  drop(...accepted, ...refused);
  const error = screen.getByText(/huge:.*20 MiB/);
  expect(error.textContent).toMatch(/picture:.*5 MiB/);
  expect(error.textContent).toContain(`${maxAttachmentNameLength} characters`);
  expect(error.textContent).toMatch(/excess:.*50 MiB/);
  for (const file of refused) expect(vi.spyOn(file, "arrayBuffer")).not.toHaveBeenCalled();
  await waitFor(() => expect(upload).toHaveBeenCalledTimes(4));
  expect(upload.mock.calls.map(([, bytes]) => bytes.length)).toEqual(
    accepted.map((file) => file.size),
  );
});

test("a drop keeps the first ten chips and explains the eleventh", async () => {
  const { source } = start();
  const upload = vi
    .spyOn(source, "upload")
    .mockImplementation(async (name) => ok({ ...stored, name }));
  await openSession();
  drop(...Array.from({ length: maxMessageAttachments + 1 }, (_, i) => note(`file${i + 1}`)));
  expect(screen.getByText(/file11:.*10 attachments/)).toBeTruthy();
  await waitFor(() => expect(upload).toHaveBeenCalledTimes(maxMessageAttachments));
  expect(screen.getAllByRole("group", { name: /ready/ })).toHaveLength(maxMessageAttachments);
});

test("files that changed, disappeared, or were removed during the read never upload", async () => {
  const { source, user } = start();
  const upload = vi.spyOn(source, "upload");
  await openSession();
  const changed = note("changed"),
    gone = note("gone"),
    removed = note("removed");
  vi.spyOn(changed, "arrayBuffer").mockResolvedValue(new ArrayBuffer(4));
  vi.spyOn(gone, "arrayBuffer").mockRejectedValue(new Error("gone"));
  const read = deferred<ArrayBuffer>();
  vi.spyOn(removed, "arrayBuffer").mockReturnValue(read.promise);
  drop(changed, gone, removed);
  await chip(/changed.*failed/);
  await chip(/gone.*failed/);
  await user.click(button("Remove removed"));
  await act(async () => read.resolve(new ArrayBuffer(3)));
  expect(upload).not.toHaveBeenCalled();
});

test("a failed send restores chips and text in an empty draft and marks only the expired id", async () => {
  const { source, user } = start();
  vi.spyOn(source, "upload").mockResolvedValueOnce(ok(picture)).mockResolvedValueOnce(ok(stored));
  source.send.mockResolvedValueOnce({
    ok: false,
    failure: { message: expiredAttachmentText, code: "not_found", attachment: "dot" },
  });
  await openSession();
  await user.type(field(), "Again");
  paste(note("dot.png", "image/png"), note());
  await chip(/notes.txt.*ready/);
  enter();
  await chip(/dot.png.*failed/);
  await chip(/notes.txt.*ready/);
  expect(field().value).toBe("Again");
  expect(screen.getAllByText(expiredAttachmentText).length).toBeGreaterThan(0);
  await user.click(button("Remove dot.png"));
  enter();
  expect(source.send).toHaveBeenLastCalledWith("a", "Again", "start", ["notes"]);
});

test("a new chip prevents an earlier failed send replacing the draft", async () => {
  const { source, user } = start();
  const reply = deferred<Outcome<void>>();
  source.send.mockReturnValue(reply.promise);
  await openSession();
  await user.type(field(), "old{Enter}");
  paste(note());
  await chip(/notes.txt.*ready/);
  await act(async () => reply.resolve(failed("Busy")));
  expect(field().value).toBe("");
  expect(button("Remove notes.txt")).toBeTruthy();
});

test("a machine switch drops an upload and keeps the same session id's drafts apart", async () => {
  const source = createAgentSource({ sessions: [session("a")] });
  let status = source.getConnection();
  source.getConnection = () => status;
  const change = (machine: string) => {
    status = {
      source: "server",
      state: connectedState(2, "1", [], machine),
      machine,
      live: true,
      tooOld: false,
    };
    act(() => source.reconnect());
  };
  const upload = vi.spyOn(source, "upload").mockReturnValue(new Promise(() => {}));
  renderApp({ source });
  await openSession();
  paste(note());
  await waitFor(() => expect(upload).toHaveBeenCalledOnce());
  const commands = deferred<Outcome<{ known: boolean; commands: [] }>>();
  vi.spyOn(source, "listCommands").mockReturnValue(commands.promise);
  fireEvent.change(field(), { target: { value: "/" } });
  expect(screen.getByRole("listbox", { name: "Commands" })).toBeTruthy();
  source.listAgents.mockReturnValueOnce(new Promise(() => {}));
  change("remote");
  expect(upload.mock.calls[0]![2].aborted).toBe(true);
  expect(screen.queryByText("notes.txt")).toBeNull();
  expect(screen.queryByRole("button", { name: attach })).toBeNull();
  await act(async () => commands.resolve(ok({ known: false, commands: [] })));
  expect(screen.queryByRole("listbox")).toBeNull();
  expect(field().value).toBe("");
  change("local");
  await chip(/notes.txt.*failed/);
  expect(field().value).toBe("/");
});

test("a first message can be attachment-only, and a failed first send moves its chips to the session", async () => {
  const { source } = start();
  const startSession = vi
    .spyOn(source, "startSession")
    .mockResolvedValue({ outcome: "not-sent", session: "a", failure: { message: "Busy" } });
  vi.spyOn(source, "upload").mockResolvedValue(ok(picture));
  await screen.findByRole("button", { name: attach });
  drop(note("dot.png", "image/png"));
  await chip(/dot.png.*ready/);
  enter();
  expect(startSession).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: "", attachments: ["dot"] }),
  );
  await screen.findByText("Busy");
  await chip(/dot.png.*ready/);
  enter();
  expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "", "start", ["dot"]);
});

test.each([
  ["steer", false],
  ["queue", true],
] as const)("a %s carries uploaded ids", async (delivery, altKey) => {
  const { source } = startApp({ sessions: [session("a", { state: "working" })] });
  vi.spyOn(source, "upload").mockResolvedValue(ok(picture));
  await openSession();
  drop(note("dot.png", "image/png"));
  await chip(/dot.png.*ready/);
  fireEvent.keyDown(field(), { key: "Enter", altKey });
  expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "", delivery, ["dot"]);
});

const queued = { ...queueEntry("first", "follow-up", "Follow"), attachments: [stored, picture] };
test.each(["Edit", "Alt+Up"])(
  "%s puts ready chips back without uploading and blocks another edit",
  async (action) => {
    const { source, user } = start();
    const upload = vi.spyOn(source, "upload");
    source.setQueue("a", [
      { ...queueEntry("steer", "steer"), attachments: [picture] },
      queueEntry("another"),
      queued,
    ]);
    await openSession();
    await screen.findByText("+2 attachments");
    expect(screen.getByText("+1 attachment")).toBeTruthy();
    if (action === "Edit") await user.click(screen.getAllByRole("button", { name: "Edit" })[1]!);
    else fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true });
    await chip(/dot.png.*ready/);
    await chip(/notes.txt.*ready/);
    expect(field().value).toBe("Follow");
    await user.clear(field());
    expect(screen.getAllByRole("button", { name: "Edit" })[0]!.hasAttribute("data-disabled")).toBe(
      true,
    );
    fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true });
    expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "first");
    expect(upload).not.toHaveBeenCalled();
    enter();
    expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "", "start", ["notes", "dot"]);
  },
);

test("Send now starts with the entry's ids and restores the entry on failure", async () => {
  const { source, user } = start();
  source.setQueue("a", [queued]);
  source.send.mockResolvedValue(failed("Busy"));
  await openSession();
  await user.click(await screen.findByRole("button", { name: "Send now" }));
  expect(source.send).toHaveBeenCalledExactlyOnceWith("a", "Follow", "start", ["notes", "dot"]);
  await chip(/dot.png.*ready/);
  expect(field().value).toBe("Follow");
});

test("removing a queued entry discards its attachments", async () => {
  const { source, user } = start();
  source.setQueue("a", [queued]);
  source.unqueue.mockResolvedValue(done());
  await openSession();
  await user.click(await screen.findByRole("button", { name: "Remove" }));
  expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "first");
  expect(screen.queryByText("dot.png")).toBeNull();
  expect(source.send).not.toHaveBeenCalled();
});

test("timeline chips show hidden marks without controls, with or without text", async () => {
  const { source } = start();
  await openSession();
  act(() => {
    source.write("a", {
      kind: "user",
      text: "Look",
      id: "one",
      time: 1,
      attachments: [{ ...stored, name: "a\u202eb" }],
    });
    source.write("a", { kind: "user", text: "", id: "two", time: 2, attachments: [picture] });
  });
  await chip(/dot.png.*image/);
  const [first, second] = screen.getAllByRole("article", { name: "You" });
  expect(first!.textContent).toContain("Look");
  expect(first!.querySelector('[data-hidden-character="U+202E"]')).toBeTruthy();
  expect(second!.textContent).toBe("dot.png68 bytes");
  expect(second!.querySelector("button,img,p")).toBeNull();
});

test("changing the chosen agent keeps ready chips but cannot start an unsupported message", async () => {
  const { source, user } = startApp({
    sessions: [],
    agents: [agentWith("first", { files: true }), agentWith("second", {})],
  });
  const start = vi.spyOn(source, "startSession");
  await screen.findByRole("button", { name: attach });
  drop(note());
  await chip(/notes.txt.*ready/);
  await user.click(screen.getByRole("combobox", { name: "Agent" }));
  await user.click(await screen.findByRole("option", { name: "second" }));
  expect(screen.queryByRole("button", { name: attach })).toBeNull();
  expect(button("Send").getAttribute("aria-description")).toMatch(/Choose an agent/);
  enter();
  expect(start).not.toHaveBeenCalled();
  await user.click(button("Remove notes.txt"));
  await user.type(field(), "go{Enter}");
  expect(start).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ agent: "second", text: "go" }),
  );
});

test("while an edit is being taken a second edit and a drop cannot replace its chips", async () => {
  const { source, user } = start();
  const waiting = deferred<Outcome<void>>();
  source.unqueue.mockReturnValue(waiting.promise);
  source.setQueue("a", [queued, queueEntry("another")]);
  const upload = vi.spyOn(source, "upload");
  await openSession();
  await user.click((await screen.findAllByRole("button", { name: "Edit" }))[0]!);
  expect(button(attach).hasAttribute("data-disabled")).toBe(true);
  drop(note());
  fireEvent.keyDown(field(), { key: "ArrowUp", altKey: true });
  await user.type(field(), "afterwards");
  await act(async () => waiting.resolve(done()));
  expect(source.unqueue).toHaveBeenCalledExactlyOnceWith("a", "first");
  expect(upload).not.toHaveBeenCalled();
  expect(field().value).toBe("Follow\nafterwards");
  await chip(/dot.png.*ready/);
});

test("forgetting a session cancels work and forgets the bounded draft", async () => {
  const { source } = start();
  const upload = vi.spyOn(source, "upload").mockReturnValue(new Promise(() => {}));
  await openSession();
  expect(field().maxLength).toBe(maxMessageLength * 2);
  drop(note());
  await waitFor(() => expect(upload).toHaveBeenCalledOnce());
  act(() => source.remove({ sessions: ["a"] }));
  expect(upload.mock.calls[0]![2].aborted).toBe(true);
  act(() => source.put({ sessions: [session("a")] }));
  await openSession();
  expect(screen.queryByText("notes.txt")).toBeNull();
});

test("the attachment failure line bounds a large selection of refused names", async () => {
  startApp({ sessions: [session("a")], agents: [agentWith("sample-ready", { images: true })] });
  await openSession();
  drop(...Array.from({ length: maxMessageAttachments + 1 }, (_, i) => note(`refused-${i}.`)));
  expect(screen.getByText(/refused-0/).textContent).not.toContain(
    `refused-${maxMessageAttachments}.`,
  );
});

test("the first send is blocked until the upload finishes and while the session starts", async () => {
  const { source } = start();
  const file = deferred<Outcome<Attachment>>();
  const upload = vi.spyOn(source, "upload").mockReturnValue(file.promise);
  const startSession = vi.spyOn(source, "startSession").mockReturnValue(new Promise(() => {}));
  await screen.findByRole("button", { name: attach });
  drop(note());
  await chip(/notes.txt.*uploading/);
  enter();
  expect(startSession).not.toHaveBeenCalled();
  await act(async () => file.resolve(ok(stored)));
  enter();
  enter();
  drop(note());
  expect(startSession).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ text: "", attachments: ["notes"] }),
  );
  expect(upload).toHaveBeenCalledOnce();
  expect(button("Remove notes.txt").hasAttribute("data-disabled")).toBe(true);
});
