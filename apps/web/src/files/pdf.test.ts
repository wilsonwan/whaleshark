import { mediaPageBytes } from "@whaleshark/protocol";
import { expect, test, vi, onTestFinished } from "vite-plus/test";
import { failed, ok, type SessionSource } from "../sessions";
import { openPdf, pdfBytes, PdfChanged } from "./pdf";

const source = { attachment: "report" };

function sample(length: number) {
  const data = new Uint8Array(length).map((_, index) => index % 251);
  const read = vi.fn<SessionSource["readMedia"]>(async (_source, { offset, length }) =>
    ok({
      bytes: data.slice(offset, offset + length),
      version: "one",
      size: data.length,
    }),
  );
  return { data, read, controller: new AbortController() };
}

test("seeks in bounded parts, pins the first version and saves the original bytes", async () => {
  const { data, read, controller } = sample(3 * mediaPageBytes + 3);
  const file = await pdfBytes(read, source, undefined, controller.signal);
  expect(await file.range(mediaPageBytes, data.length)).toEqual(data.slice(mediaPageBytes));
  expect(read.mock.calls.map(([, part]) => part.offset)).toEqual([
    0,
    mediaPageBytes,
    2 * mediaPageBytes,
    3 * mediaPageBytes,
  ]);
  expect(new Uint8Array(await (await file.original()).arrayBuffer())).toEqual(data);
  for (const [from, part] of read.mock.calls.slice(1)) {
    expect(from).toEqual(source);
    expect(part.length).toBeLessThanOrEqual(mediaPageBytes);
    expect(part.version).toBe("one");
  }
});

test("a late reply after close cannot continue a read", async () => {
  const { read, controller } = sample(3 * mediaPageBytes);
  const file = await pdfBytes(read, source, "one", controller.signal);
  const pending = file.original();
  controller.abort();
  await expect(pending).rejects.toMatchObject({ name: "AbortError" });
  expect(read).toHaveBeenCalledTimes(2);
});

test("mismatched versions, changed sizes and server change notices stop reading", async () => {
  const { read, controller } = sample(2 * mediaPageBytes);
  const local = { session: "s", path: "x.pdf" };
  await expect(pdfBytes(read, local, "old", controller.signal)).rejects.toThrow(PdfChanged);
  const file = await pdfBytes(read, local, "one", controller.signal);
  expect(read.mock.calls[0]![1].version).toBe("old");
  read.mockResolvedValueOnce(ok({ size: 1, version: "one", bytes: new Uint8Array(1) }));
  await expect(file.original()).rejects.toThrow(PdfChanged);
  read.mockResolvedValueOnce(failed("Changed", "changed"));
  await expect(file.range(0, 1)).rejects.toThrow(PdfChanged);
  read.mockResolvedValueOnce(ok({ size: file.size, version: "one", bytes: new Uint8Array(0) }));
  await expect(file.range(0, 1)).rejects.toThrow("Incomplete");
});

function report(count: number, protectedFile = false) {
  const pages = Array.from({ length: count }, (_, i) => `${i + 3} 0 R`).join(" ");
  const objects = [
    "/Type /Catalog /Pages 2 0 R",
    `/Type /Pages /Count ${count} /Kids [${pages}]`,
    ...Array.from(
      { length: count },
      () => "/Type /Page /Parent 2 0 R /MediaBox [0 0 360 440] /Resources <<>>",
    ),
  ];
  let trailer = "";
  if (protectedFile) {
    objects.push(
      "/Filter /Standard /V 2 /Length 128 /R 3 /P -4 /O <b9dfb8f2ff2490020f35f66196b1ae0d2b88f6d2df0bd905fad9b3a7d8dc3c06> /U <48e3d826e2274c5307e521b973d45b6028bf4e5e4e758a4164004e56fffa0108>",
    );
    trailer = `/Encrypt ${objects.length} 0 R /ID [<BAE6AA99EAC610D08F761049643A5800><BAE6AA99EAC610D08F761049643A5800>]`;
  }
  if (count > 1)
    objects.push(
      `/Length ${mediaPageBytes * 2} >>\nstream\n${" ".repeat(mediaPageBytes * 2)}\nendstream`,
    );
  return documentBytes(objects, trailer);
}

function documentBytes(objects: string[], trailer = "") {
  let text = "%PDF-1.6\n";
  let table = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const [i, object] of objects.entries()) {
    table += String(text.length).padStart(10, "0") + " 00000 n \n";
    text += `${i + 1} 0 obj\n<<${object}${object.endsWith("endstream") ? "" : ">>"}\nendobj\n`;
  }

  return new TextEncoder().encode(
    text +
      table +
      `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R ${trailer} >>\nstartxref\n${text.length}\n%%EOF\n`,
  );
}

async function parse(bytes: Uint8Array) {
  vi.stubGlobal("DOMMatrix", class {});
  const { read, controller, data } = sample(bytes.length);
  data.set(bytes);
  onTestFinished(() => {
    controller.abort();
    vi.unstubAllGlobals();
  });
  const file = await pdfBytes(read, source, undefined, controller.signal);
  const prompts: boolean[] = [];
  const book = openPdf(
    file,
    controller.signal,
    ({ submit, wrong }) => {
      prompts.push(wrong);
      submit(wrong ? "river" : "wrong");
    },
    () => controller.abort(),
  );
  return { book, prompts, file, read };
}

test("opens page one of 500 without fetching the entire document", async () => {
  const { book, read } = await parse(report(500));
  const document = await book;
  expect(document.numPages).toBe(500);
  expect((await document.getPage(1)).getViewport({ scale: 1 }).width).toBe(360);
  expect(read.mock.calls.some(([, part]) => part.offset >= mediaPageBytes)).toBe(true);
  expect(read.mock.calls.some(([, part]) => part.offset === mediaPageBytes / 2)).toBe(false);
});

test("each opening prompts again, retries locally and keeps the encrypted original", async () => {
  const bytes = report(1, true);
  for (let i = 0; i < 2; i++) {
    const { book, prompts, file, read } = await parse(bytes);
    expect((await book).numPages).toBe(1);
    expect(prompts).toEqual([false, true]);
    expect(read).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(read.mock.calls)).not.toContain("river");
    expect(new Uint8Array(await (await file.original()).arrayBuffer())).toEqual(bytes);
  }
});

test("a broken report remains available to save", async () => {
  const bytes = new TextEncoder().encode("broken");
  const { book, file } = await parse(bytes);
  await expect(book).rejects.toThrow();
  expect(await (await file.original()).text()).toBe("broken");
});

test("a predefined Japanese character map makes the text available to Find", async () => {
  const contents = "BT /F 12 Tf 30 300 Td <82A0> Tj ET";
  const { book } = await parse(
    documentBytes([
      "/Type /Catalog /Pages 2 0 R",
      "/Type /Pages /Count 1 /Kids [3 0 R]",
      "/Type /Page /Parent 2 0 R /MediaBox [0 0 360 440] /Resources << /Font << /F 4 0 R >> >> /Contents 6 0 R",
      "/Type /Font /Subtype /Type0 /BaseFont /HeiseiMin-W3 /Encoding /90ms-RKSJ-H /DescendantFonts [5 0 R]",
      "/Type /Font /Subtype /CIDFontType0 /BaseFont /HeiseiMin-W3 /CIDSystemInfo << /Registry (Adobe) /Ordering (Japan1) /Supplement 2 >>",
      `/Length ${contents.length} >>\nstream\n${contents}\nendstream`,
    ]),
  );
  const page = await (await book).getPage(1);
  expect((await page.getTextContent()).items).toContainEqual(
    expect.objectContaining({ str: "あ" }),
  );
});

test.each([
  ["fax", "/BPC 1 /F [/AHx /CCF] /DP [null << /Columns 8 /Rows 1 >>] ID 3514"],
  [
    "JPEG 2000",
    "/BPC 8 /F [/AHx /JPXDecode] ID " +
      "ff4fff510029000000000008000000010000000000000000000000080000000100000000000000000001070101" +
      "ff52000c00000001000004040001ff5c00044040ff90000a0000000000140001ff93df801809667fffd9",
  ],
])("a %s scan decodes to a black row instead of a blank page", async (_, image) => {
  const contents = `BI /W 8 /H 1 /CS /G ${image}> EI`;
  const { book } = await parse(
    documentBytes([
      "/Type /Catalog /Pages 2 0 R",
      "/Type /Pages /Count 1 /Kids [3 0 R]",
      "/Type /Page /Parent 2 0 R /MediaBox [0 0 8 1] /Resources <<>> /Contents 4 0 R",
      `/Length ${contents.length} >>\nstream\n${contents}\nendstream`,
    ]),
  );
  const page = await (await book).getPage(1);
  const { argsArray } = await page.getOperatorList();
  expect(argsArray).toContainEqual([
    expect.objectContaining({
      width: 8,
      height: 1,
      data: new Uint8ClampedArray(Array.from({ length: 32 }, (_, i) => (i % 4 === 3 ? 255 : 0))),
    }),
  ]);
});
