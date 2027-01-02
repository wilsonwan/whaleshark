import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { expect, test, vi } from "vite-plus/test";
import type { PDFDocumentProxy } from "pdfjs-dist";
import { failed, ok, type SessionSource } from "../sessions";
import { createAgentSource, openSession } from "../test/agents";
import { renderApp } from "../test/app";
import { createMockFilesSource, item, viewer } from "../test/files";
import { showTool } from "../test/git";
import { session } from "../test/sessions";
import { agentItem, userItem } from "../test/timeline";
import { writeSavedSetting } from "../saved-settings";
import * as pdf from "./pdf";

const name = "River.PdF";
async function setup(features = ["media"]) {
  const source = createAgentSource({
    sessions: [session("a")],
    features,
    timelines: {
      a: [
        userItem(1, "Read this", {
          attachments: [{ id: "first", name, kind: "file", size: 3, mediaType: null }],
        }),
        agentItem(2, `See ${name} and [the report](${name}).`),
        userItem(3, "Another question"),
      ],
    },
  });
  const read = vi.fn<SessionSource["readMedia"]>(async () =>
    ok({ version: "binary", size: 3, bytes: new Uint8Array(3) }),
  );
  const draws: number[] = [];
  const texts: number[] = [];
  const open = vi.spyOn(pdf, "openPdf").mockResolvedValue({
    numPages: 500,
    async getPage(n: number) {
      return {
        getViewport: ({ scale }: { scale: number }) => ({
          width: 500 * scale,
          height: 650 * scale,
          scale,
          rotation: 0,
          convertToViewportPoint: (x: number, y: number) => [x, y],
        }),
        async getTextContent() {
          texts.push(n);
          return {
            styles: {},
            items: [
              {
                str: n === 500 ? "at the Bank and bank again" : "River",
                transform: [12, 0, 0, 12, 4, 20],
                width: 90,
              },
            ],
          };
        },
        render() {
          draws.push(n);
          return { promise: Promise.resolve(), cancel() {} };
        },
        cleanup() {},
      };
    },
  } as unknown as PDFDocumentProxy);
  const app = renderApp({
    source: Object.assign(source, { readMedia: read }),
    files: createMockFilesSource({ [name]: { hidden: "binary", size: 3 } }),
  });
  await openSession();
  const link = await screen.findByRole("button", { name: "the report" });
  return { ...app, source, read, open, draws, texts, link };
}

test("a sent file opens only on demand by upload ID and closes back to its message", async () => {
  const { read, user, source, open } = await setup();
  expect(read).not.toHaveBeenCalled();
  const button = screen.getByRole("button", { name: "Open " + name });
  await user.click(button);
  const dialog = await screen.findByRole("dialog", { name });
  await within(dialog).findByText("1 / 500");
  expect(read.mock.calls[0]![0]).toEqual({ attachment: "first" });
  expect(within(dialog).queryByText("Open in Files")).toBeNull();
  await user.click(within(dialog).getByLabelText("Close"));
  expect(open.mock.calls[0]![1].aborted).toBe(true);
  await waitFor(() => expect(document.activeElement).toBe(button));
  await user.click(button);
  await act(async () => source.reconnect());
  expect(open.mock.calls.at(-1)![1].aborted).toBe(true);
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("names, links and Files respect the dialog and pane choice and use the file version", async () => {
  const { read, user, link } = await setup();
  await user.click(screen.getByRole("button", { name }));
  const dialog = await screen.findByRole("dialog");
  await within(dialog).findByText("1 / 500");
  expect(read).toHaveBeenCalledWith(
    { session: "a", path: name },
    expect.objectContaining({ version: "binary" }),
  );
  await user.click(within(dialog).getByText("Open in Files"));
  await within(viewer(name)).findByText("1 / 500");
  expect(screen.queryByRole("dialog")).toBeNull();
  writeSavedSetting("reader.fileLinks", "pane");
  await user.click(link);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect(item(/^River/).getAttribute("aria-selected")).toBe("true");
});

test("Files tracks scroll and zoom, renders nearby pages and finds exact matches on an unseen page", async () => {
  const { user, draws, texts } = await setup();
  await showTool("files");
  await user.click(item(/^River/));
  const area = await screen.findByLabelText("Contents of " + name);
  await screen.findByText("1 / 500");
  const prev = screen.getByLabelText<HTMLButtonElement>("Previous page");
  const next = screen.getByLabelText<HTMLButtonElement>("Next page");
  expect(prev.disabled).toBe(true);
  await user.click(next);
  expect(screen.getByText("2 / 500")).toBeTruthy();
  await user.click(prev);
  fireEvent.scroll(area, { target: { scrollTop: 1680 } });
  expect(screen.getByText("3 / 500")).toBeTruthy();
  await user.click(screen.getByLabelText("Zoom in"));
  expect(screen.getByText("125%")).toBeTruthy();
  expect(area.scrollTop).toBeGreaterThan(1680);
  area.scrollTop = 1000;
  await user.click(screen.getByLabelText("Fit to width"));
  expect(area.scrollTop).toBeCloseTo(1680);
  expect(screen.getByText("Fit")).toBeTruthy();
  expect(screen.getByText("3 / 500")).toBeTruthy();
  expect(draws).not.toContain(500);
  expect(texts).toEqual([]);
  expect(area.querySelectorAll("canvas").length).toBeLessThan(6);
  expect(fireEvent.keyDown(document.body, { key: "f", ctrlKey: true })).toBe(true);
  fireEvent.keyDown(viewer(name), { key: "f", ctrlKey: true });
  const find = await screen.findByLabelText("Find in PDF");
  expect(document.activeElement).toBe(find);
  fireEvent.change(find, { target: { value: "bank" } });
  await screen.findByText("1/2");
  expect(screen.getByText("500 / 500")).toBeTruthy();
  expect(next.disabled).toBe(true);
  // The count is known before the page of the match has drawn its text.
  const marked = (text: string) =>
    waitFor(() => expect(area.querySelector("mark")?.textContent).toBe(text));
  await marked("Bank");
  fireEvent.keyDown(find, { key: "Enter", shiftKey: true });
  await marked("bank");
  expect(screen.getByText("2/2")).toBeTruthy();
  fireEvent.keyDown(find, { key: "Enter" });
  expect(screen.getByText("1/2")).toBeTruthy();
  fireEvent.change(find, { target: { value: "hill" } });
  expect(area.querySelector("mark")).toBeNull();
  await screen.findByText("0/0");
  fireEvent.keyDown(find, { key: "Escape" });
  expect(document.activeElement).toBe(area);
  expect(screen.queryByLabelText("Find in PDF")).toBeNull();
});

test("scrolling back near a highlighted page keeps the chosen scroll position", async () => {
  const { user, link } = await setup();
  await user.click(link);
  await screen.findByText("1 / 500");
  const area = screen.getByLabelText("Contents of " + name);
  Object.defineProperty(area, "clientHeight", { value: 500 });
  fireEvent.keyDown(area, { key: "f", ctrlKey: true });
  const input = await screen.findByLabelText("Find in PDF");
  fireEvent.change(input, { target: { value: "River" } });
  await screen.findByText("1/499");
  fireEvent.scroll(area, { target: { scrollTop: 4000 } });
  expect(area.querySelector("mark")).toBeNull();
  fireEvent.scroll(area, { target: { scrollTop: 900 } });
  await waitFor(() => expect(area.querySelector("mark")?.textContent).toBe("River"));
  expect(area.scrollTop).toBe(900);
});

test("Escape in dialog search keeps the file open", async () => {
  const { user, link } = await setup();
  await user.click(link);
  await screen.findByText("1 / 500");
  const area = screen.getByLabelText("Contents of " + name);
  fireEvent.keyDown(area, { key: "f", metaKey: true });
  const input = await screen.findByLabelText("Find in PDF");
  fireEvent.keyDown(input, { key: "Escape" });
  expect(screen.getByRole("dialog")).toBeTruthy();
  expect(document.activeElement).toBe(area);
});

test("older computers keep the chip and binary notice without media calls", async () => {
  const { read, user, link } = await setup([]);
  expect(screen.getByRole("group", { name: /River.PdF/ })).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Open " + name })).toBeNull();
  await user.click(link);
  await screen.findByText(/binary file/i);
  expect(read).not.toHaveBeenCalled();
});

test("the local password form clears and focuses after a wrong password", async () => {
  const { user, link, open, read } = await setup();
  const submit = vi.fn();
  let ask: (request: pdf.PasswordRequest) => void;
  open.mockImplementationOnce(async (_file, _signal, request) => {
    ask = request;
    request({ wrong: false, submit });
    return new Promise<PDFDocumentProxy>(() => {});
  });
  await user.click(link);
  const field = await screen.findByLabelText<HTMLInputElement>("PDF password");
  expect(field.type).toBe("password");
  expect(field).toBe(document.activeElement);
  fireEvent.change(field, { target: { value: "a secret" } });
  fireEvent.keyDown(field, { key: "Enter" });
  expect(submit).toHaveBeenCalledWith("a secret");
  expect(field.value).toBe("");
  await act(async () => ask({ wrong: true, submit }));
  expect(screen.getByText("Incorrect password. Try again.")).toBeTruthy();
  const retry = screen.getByLabelText<HTMLInputElement>("PDF password");
  expect(retry).toBe(document.activeElement);
  expect(retry.value).toBe("");
  expect(JSON.stringify(read.mock.calls)).not.toContain("a secret");
});

test("a failed attachment read retries, a changed one reloads, and a damaged PDF still offers save", async () => {
  const { user, read, open } = await setup();
  read.mockResolvedValueOnce(failed("Lost")).mockResolvedValueOnce(failed("Changed", "changed"));
  open.mockRejectedValueOnce(new Error("damaged"));
  await user.click(screen.getByRole("button", { name: "Open " + name }));
  await user.click(await screen.findByText("Try again"));
  await user.click(await screen.findByText("Reload"));
  await screen.findByText(/damaged or uses/);
  expect(screen.getByLabelText<HTMLButtonElement>("Save " + name).disabled).toBe(false);
  const save = vi.spyOn(URL, "createObjectURL").mockImplementationOnce(() => {
    throw new Error("no space");
  });
  await user.click(screen.getByLabelText("Save " + name));
  await screen.findByText("Could not save the file.");
  expect(save).toHaveBeenCalled();
  await user.click(screen.getByText("Try again"));
  await screen.findByText("1 / 500");
});
