import { act, cleanup, screen, within } from "@testing-library/react";
import { errorCode } from "@whaleshark/protocol";
import { beforeEach, expect, test, vi } from "vite-plus/test";
import { failed, type Session } from "../sessions";
import { createMockSource, renderApp, showView, type MockOptions } from "../test/app";
import { approvalRequest } from "../test/requests";
import { needing, openItem, project, session } from "../test/sessions";
import { approvalChoices, requestClosedText, type ApprovalDetails } from "./model";

const quietAgent: MockOptions = { agent: { reply: () => [], followUp: () => [] } };

const reading = (id: string, path: string, fields: Partial<ApprovalDetails> = {}) =>
  approvalRequest(id, {
    asks: `Read ${path}?`,
    subject: { kind: "tool", name: "Read", input: JSON.stringify({ file_path: path }) },
    reads: path,
    outside: true,
    ...fields,
  });
const editing = (id: string, path: string) =>
  approvalRequest(id, {
    asks: `Edit ${path}?`,
    subject: {
      kind: "edit",
      changes: [
        {
          change: "modified",
          path,
          binary: false,
          hunks: [{ oldStart: 1, newStart: 1, lines: [{ kind: "added", text: `new ${id}` }] }],
        },
      ],
    },
    edits: true,
  });
const command = (id: string) => approvalRequest(id, { asks: `Run ${id}?` });

let now = 0;
beforeEach(() => {
  now = 10_000;
  vi.spyOn(performance, "now").mockImplementation(() => now);
});

async function opened(...requests: Array<ReturnType<typeof approvalRequest>>) {
  const entry: Session = needing("a", "approval", undefined, {}, requests[0]);
  const source = createMockSource(
    {
      projects: [project("p1")],
      sessions: [entry],
      timelines: { a: requests.map((request) => openItem(request)) },
    },
    quietAgent,
  );
  const answer = vi.spyOn(source, "answer");
  const { user } = renderApp({ source });
  await act(async () => {
    showView({ kind: "session", id: "a" });
    await Promise.resolve();
  });
  now += 600;
  return { source, answer, user };
}

const card = (name: string) => screen.findByRole("region", { name });
const button = (name: string) => screen.getByRole("button", { name });
const zod = reading("r1", "/home/ada/types/zod.d.ts");
const next = reading("r2", "/home/ada/types/next.d.ts");
const yes = { kind: "approval", choice: "once" };
const no = { kind: "approval", choice: "deny" };

test("files that wait together have one card with a row and a tick each, and one yes", async () => {
  const { user, answer } = await opened(zod, next, reading("r3", "/home/ada/hosts"));
  const region = await card("Read 3 files outside the folder?");
  const rows = within(region).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual([
    "zod.d.ts/home/ada/types",
    "next.d.ts/home/ada/types",
    "hosts/home/ada",
  ]);
  expect(screen.getAllByText("Waiting for you")).toHaveLength(3);
  await user.click(within(rows[2]!).getByRole("checkbox"));
  await user.click(button("Allow 2"));
  expect(answer.mock.calls).toEqual([
    ["a", "r1", yes],
    ["a", "r2", yes],
    ["a", "r3", no],
  ]);
  const line = await screen.findByRole("button", {
    name: "You allowed reading 2 files and denied 1",
  });
  expect(document.querySelector("[data-request-card]")).toBeNull();
  await user.click(line);
  const listed = document.getElementById(line.getAttribute("aria-controls")!)!;
  expect(
    within(listed)
      .getAllByRole("listitem")
      .map((row) => row.textContent),
  ).toEqual([
    "zod.d.ts/home/ada/typesAllowed",
    "next.d.ts/home/ada/typesAllowed",
    "hosts/home/adaDenied",
  ]);
});

test("grouped reads keep each full input beside its file and the shared rule in the picker", async () => {
  const inputs = [
    { file_path: "/notes/a.txt", offset: 12, limit: 7 },
    { file_path: "/notes/b.pdf", pages: "4-6" },
  ];
  const rule = "Read(/notes/" + "nested/".repeat(16) + "**)";
  const choices = approvalChoices([
    { id: "once", label: "Allow once", allows: true, reach: "once" },
    {
      id: "session",
      label: "Allow for this session",
      allows: true,
      reach: "session",
      words: "The rules shown on this card",
    },
    { id: "deny", label: "Deny", allows: false },
  ]);
  const { user, answer } = await opened(
    ...inputs.map((input, index) =>
      reading(`r${index}`, input.file_path, {
        choices,
        reason: `Session rules: ${rule}`,
        subject: { kind: "tool", name: "Read", input: JSON.stringify(input) },
      }),
    ),
  );
  const region = await card("Read 2 files outside the folder?");
  const rows = within(region).getAllByRole("listitem");
  expect(rows.map((row) => row.querySelector("pre")?.textContent)).toEqual(
    inputs.map((input) => JSON.stringify(input)),
  );
  const line = within(region).getByRole("combobox");
  await user.click(line);
  const full = "For the rest of this session: " + rule;
  await user.click(await screen.findByRole("option", { name: full }));
  expect(line.textContent).toBe(full);
  expect(answer).not.toHaveBeenCalled();
  await user.click(button("Allow 2 for now"));
  expect(answer.mock.calls.map(([, , given]) => given)).toEqual([
    { kind: "approval", choice: "session" },
    { kind: "approval", choice: "session" },
  ]);
});

test("grouped reads leave out an input that only names the file", async () => {
  const paths = ["/notes/a.txt", "/notes/b.txt", "/notes/c.txt", "/notes/d.txt"];
  const inputs = [
    { action: "read", resources: [paths[0]] },
    { action: "read", resources: [paths[1]], metadata: {} },
    { file_path: paths[2] },
    { file_path: paths[3], limit: 7 },
  ];
  await opened(
    ...inputs.map((input, index) =>
      reading(`r${index}`, paths[index]!, {
        subject: { kind: "tool", name: "read", input: JSON.stringify(input) },
      }),
    ),
  );
  const rows = within(await card("Read 4 files outside the folder?")).getAllByRole("listitem");
  expect(rows.map((row) => row.querySelector("pre")?.textContent)).toEqual([
    undefined,
    undefined,
    undefined,
    JSON.stringify(inputs[3]),
  ]);
});

test("without a tick there is nothing to allow, and Deny refuses all", async () => {
  const { user, answer } = await opened(zod, next);
  const region = await card("Read 2 files outside the folder?");
  for (const tick of within(region).getAllByRole("checkbox")) await user.click(tick);
  expect(button("Allow").getAttribute("aria-disabled")).toBe("true");
  await user.click(button("Deny"));
  expect(answer.mock.calls).toEqual([
    ["a", "r1", no],
    ["a", "r2", no],
  ]);
});

test("edits show every change, and the reach goes to each", async () => {
  const { user, answer } = await opened(editing("r1", "src/a.ts"), editing("r2", "src/b.ts"));
  const region = await card("Edit 2 files?");
  for (const path of ["src/a.ts", "src/b.ts"])
    expect(within(region).getByRole("region", { name: `Diff of ${path}` })).toBeTruthy();
  expect(within(region).getByRole("checkbox", { name: "Allow a.ts" })).toBeTruthy();
  await user.click(within(region).getByRole("combobox", { name: "How far this reaches" }));
  await user.click(await screen.findByRole("option", { name: "For the rest of this session" }));
  await user.click(button("Allow 2 for now"));
  expect(answer.mock.calls.map(([, , given]) => given)).toEqual([
    { kind: "approval", choice: "session" },
    { kind: "approval", choice: "session" },
  ]);
  await user.click(
    await screen.findByRole("button", { name: "You allowed editing 2 files for this session" }),
  );
  expect(screen.getAllByText("Allowed for this session")).toHaveLength(2);
});

test("commands keep a card each", async () => {
  const { user, answer } = await opened(command("r1"), command("r2"));
  await card("Run r1?");
  expect(screen.getAllByText("Waiting for you")).toHaveLength(2);
  await user.click(button("Allow"));
  expect(answer.mock.calls).toEqual([["a", "r1", yes]]);
  await card("Run r2?");
});

test("a reason is said once when it is the same for all, and with its file when it is not", async () => {
  const because = (id: string, reason: string) => reading(id, `/${id}`, { reason });
  await opened(because("r1", "For the types"), because("r2", "For the types"));
  const region = await card("Read 2 files outside the folder?");
  expect(within(region).getAllByText("For the types")).toHaveLength(1);
  document.body.replaceChildren();
  await opened(because("r1", "For the types"), because("r2", "For the routes"));
  const rows = within(await card("Read 2 files outside the folder?")).getAllByRole("listitem");
  expect(rows.map((row) => row.textContent)).toEqual(["r1/For the types", "r2/For the routes"]);
});

test("a file that joins the open card is not allowed before it was in sight for a moment", async () => {
  const { source, user, answer } = await opened(zod);
  await card("Read /home/ada/types/zod.d.ts?");
  act(() => void source.write("a", openItem(next)));
  await card("Read 2 files outside the folder?");
  await user.click(button("Allow 2"));
  now += 599;
  await user.click(button("Allow 2"));
  await user.click(button("Deny"));
  expect(answer).not.toHaveBeenCalled();
  now += 1;
  await user.click(button("Allow 2"));
  expect(answer).toHaveBeenCalledTimes(2);
});

test("a file that is asked for while the answer is on its way is not answered with it", async () => {
  const { source, user, answer } = await opened(zod, next);
  await card("Read 2 files outside the folder?");
  answer.mockReturnValue(new Promise(() => {}));
  await user.click(button("Allow 2"));
  act(() => void source.write("a", openItem(reading("r3", "/home/ada/hosts"))));
  await card("Read 2 files outside the folder?");
  expect(answer).toHaveBeenCalledTimes(2);
});

test("what to do instead refuses all, and goes with the last one only", async () => {
  const { user, answer } = await opened(zod, next);
  await card("Read 2 files outside the folder?");
  await user.click(screen.getByRole("textbox", { name: "What to do instead" }));
  await user.paste("Look in the docs");
  await user.click(button("Send"));
  expect(answer.mock.calls).toEqual([
    ["a", "r1", no],
    ["a", "r2", { ...no, instead: "Look in the docs" }],
  ]);
  expect(
    await screen.findByRole("button", { name: "You denied reading 2 files: “Look in the docs”" }),
  ).toBeTruthy();
});

test("what to do instead stands in the message box when the files were answered elsewhere", async () => {
  const { source, user, answer } = await opened(zod, next);
  await card("Read 2 files outside the folder?");
  answer.mockResolvedValue(failed(requestClosedText, errorCode.requestClosed));
  await user.click(screen.getByRole("textbox", { name: "What to do instead" }));
  await user.paste("Look in the docs");
  await user.click(button("Send"));
  await act(async () => source.put({ sessions: [session("a", { state: "working" })] }));
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  expect(box.value).toBe("Look in the docs");
});

test("when one answer fails, only that file is still asked, and the failure is said", async () => {
  const { source, user, answer } = await opened(zod, next, reading("r3", "/home/ada/hosts"));
  await card("Read 3 files outside the folder?");
  const refused = { message: "The server is busy.", code: errorCode.invalidParams };
  answer.mockResolvedValueOnce({ ok: false, failure: refused });
  await user.click(button("Allow 3"));
  expect(await screen.findByText("The server is busy.")).toBeTruthy();
  await card("Read /home/ada/types/zod.d.ts?");
  await user.click(button("Allow"));
  expect(answer).toHaveBeenLastCalledWith("a", "r1", yes);
  expect(source.getState()?.sessions[0]?.state).toBe("working");
});

test("words written after one answer failed are kept when that file is answered elsewhere", async () => {
  const { source, user, answer } = await opened(zod, next);
  await card("Read 2 files outside the folder?");
  answer.mockResolvedValueOnce(failed("The server is busy.", errorCode.invalidParams));
  await user.click(button("Allow 2"));
  await card("Read /home/ada/types/zod.d.ts?");
  await user.type(screen.getByRole("textbox", { name: "What to do instead" }), "Skip it");
  act(() => source.put({ sessions: [session("a", { state: "working" })] }));
  const box = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Message" });
  expect(box.value).toBe("Skip it");
});

test("a file without a tick stays so when the oldest file is answered elsewhere", async () => {
  const { source, user } = await opened(zod, next, reading("r3", "/home/ada/hosts"));
  const rows = within(await card("Read 3 files outside the folder?")).getAllByRole("checkbox");
  await user.click(rows[1]!);
  await act(() => source.answer("a", "r1", { kind: "approval", choice: "once" }));
  const left = within(await card("Read 2 files outside the folder?")).getAllByRole("checkbox");
  expect(left.map((tick) => tick.getAttribute("aria-checked"))).toEqual(["false", "true"]);
  expect(button("Allow 1")).toBeTruthy();
});

test("a separate instruction stays with its file after the command is allowed", async () => {
  const { user, answer } = await opened(command("c"), zod, next);
  await user.click(button("1 of 3 · Next request"));
  await user.click(button("2 of 3 · Next request"));
  const field = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What to do instead" });
  await user.type(field(), "Use the cache");
  await user.click(button("3 of 3 · Next request"));
  await user.click(button("Allow"));
  await card(zod.asks!);
  expect(field().value).toBe("");
  await user.click(button("1 of 2 · Next request"));
  expect(field().value).toBe("Use the cache");
  await user.click(button("Send"));
  expect(answer.mock.calls).toEqual([
    ["a", "c", yes],
    ["a", "r2", { ...no, instead: "Use the cache" }],
  ]);
});

test.each(["r1", "r2"])("reopening keeps instructions with file %s alone", async (id) => {
  const { user } = await opened(command("c"), zod, next);
  await user.click(button("1 of 3 · Next request"));
  if (id === "r2") await user.click(button("2 of 3 · Next request"));
  await user.click(screen.getByRole("combobox", { name: "How far this reaches" }));
  await user.click(await screen.findByRole("option", { name: "For the rest of this session" }));
  const field = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What to do instead" });
  await user.type(field(), "Use the cache");
  cleanup();
  const reopened = await opened(command("c"), zod, next);
  await reopened.user.click(button("Allow"));
  if (id === "r2") await reopened.user.click(button("1 of 2 · Next request"));
  expect(field().value).toBe("Use the cache");
  await reopened.user.clear(field());
  expect(button("Allow")).toBeTruthy();
  await reopened.user.type(field(), "Use the cache");
  now += 600;
  await reopened.user.click(button("Send"));
  expect(reopened.answer.mock.calls).toEqual([
    ["a", "c", yes],
    ["a", id, { ...no, instead: "Use the cache" }],
  ]);
});

test("reopening starts with the approval defaults", async () => {
  const { user, source } = await opened(zod, next);
  await user.click(screen.getAllByRole("checkbox")[1]!);
  await user.click(screen.getByRole("combobox", { name: "How far this reaches" }));
  await user.click(await screen.findByRole("option", { name: "For the rest of this session" }));
  await user.type(screen.getByRole("textbox", { name: "What to do instead" }), "Skip both");
  cleanup();
  renderApp({ source });
  await act(async () => showView({ kind: "session", id: "a" }));
  const group = await card("Read 2 files outside the folder?");
  expect(
    within(group).getByRole<HTMLTextAreaElement>("textbox", { name: "What to do instead" }).value,
  ).toBe("Skip both");
  cleanup();
  await opened(zod, next);
  expect(
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What to do instead" }).value,
  ).toBe("");
  expect(screen.getAllByRole("checkbox").map((row) => row.getAttribute("aria-checked"))).toEqual([
    "true",
    "true",
  ]);
  expect(button("Allow 2")).toBeTruthy();
});

test("group instructions stay in memory after a partial failure", async () => {
  const { user, answer } = await opened(zod, next);
  answer
    .mockResolvedValueOnce({ ok: true, value: undefined })
    .mockResolvedValueOnce(failed("Try again", errorCode.invalidParams));
  const field = () =>
    screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What to do instead" });
  await user.type(field(), "Skip both{Enter}");
  await screen.findByText("Try again");
  expect(field().value).toBe("Skip both");
  cleanup();
  await opened(zod, next);
  expect(field().value).toBe("");
});

test("each grouped file has a link and an outcome at its own place", async () => {
  const { user, source } = await opened(zod);
  act(() => {
    source.write("a", {
      id: "between",
      kind: "agent",
      author: "Sample agent",
      model: null,
      text: "Between",
      time: now,
      streaming: false,
    });
    source.write("a", openItem(next));
  });
  const group = await card("Read 2 files outside the folder?");
  const history = await card("Conversation");
  const links = within(history).getAllByRole("button", { name: /^Show request:/ });
  expect(links).toHaveLength(2);
  await user.click(within(group).getByRole("button", { name: "Read 2 files outside the folder?" }));
  await user.click(button("1 of 2 · Next request"));
  expect(document.activeElement?.getAttribute("data-request")).toBe("r2");
  await user.click(links[0]!);
  expect(document.activeElement?.getAttribute("data-request")).toBe("r1");
  await user.click(links[1]!);
  expect(document.activeElement?.getAttribute("data-request")).toBe("r2");
  expect(await card("Read 2 files outside the folder?")).toBe(group);
  now += 600;
  await user.click(button("Allow 2"));
  await screen.findByRole("button", { name: "You allowed reading 2 files" });
  for (const seq of [1, 3])
    expect(history.querySelector('[data-seq="' + seq + '"]')?.textContent).toContain("You allowed");
});
