import { mediaFeature, mediaPageBytes } from "@whaleshark/protocol";
import type { PDFDocumentProxy } from "pdfjs-dist";
import type { ConnectionStatus, MediaSource, SessionSource } from "../sessions";

export const isPdf = (name: string) => /\.pdf$/i.test(name);

export function pdfConnection(status: ConnectionStatus) {
  if (
    status.source === "server" &&
    status.live &&
    status.state.state === "connected" &&
    status.state.features.includes(mediaFeature)
  )
    return JSON.stringify([status.machine, status.state.machine, status.state.connection]);
}

export class PdfChanged extends Error {}

const chunk = 65536;

export async function pdfBytes(
  read: SessionSource["readMedia"],
  source: MediaSource,
  known: string | undefined,
  signal: AbortSignal,
) {
  async function part(offset: number, length: number, version?: string, size?: number) {
    signal.throwIfAborted();
    const reply = await read(source, { offset, length, version });
    signal.throwIfAborted();
    if (!reply.ok) {
      if (reply.failure.code === "changed") throw new PdfChanged();
      throw new Error("Could not read the PDF.");
    }
    const page = reply.value;
    if (
      (version !== undefined && page.version !== version) ||
      (size !== undefined && page.size !== size)
    )
      throw new PdfChanged();
    if (page.bytes.length !== Math.min(length, page.size - offset))
      throw new Error("Incomplete PDF read.");
    return page;
  }

  const { bytes, version, size } = await part(0, chunk, known);
  async function range(start: number, end: number) {
    signal.throwIfAborted();
    if (start < 0 || start > end || end > size) throw new RangeError();
    const data = new Uint8Array(end - start);
    for (let at = start; at < end; at += mediaPageBytes) {
      const next = await part(at, Math.min(end - at, mediaPageBytes), version, size);
      data.set(next.bytes, at - start);
    }
    return data;
  }
  async function original() {
    signal.throwIfAborted();
    const parts = [bytes];
    for (let at = bytes.length; at < size; at += mediaPageBytes)
      parts.push(await range(at, Math.min(at + mediaPageBytes, size)));
    return new Blob(parts, { type: "application/pdf" });
  }
  return { bytes, size, range, original };
}

export type PdfBytes = Awaited<ReturnType<typeof pdfBytes>>;
export type PasswordRequest = { wrong: boolean; submit: (password: string) => void };

const decoders = [
  new URL("../../node_modules/pdfjs-dist/wasm/jbig2_nowasm_fallback.js", import.meta.url),
  new URL("../../node_modules/pdfjs-dist/wasm/openjpeg_nowasm_fallback.js", import.meta.url),
];

class PdfResources {
  async fetch({ kind, filename }: { kind: string; filename: string }) {
    if (kind !== "cMapUrl") throw new Error("Unsupported PDF resource");
    const { characterMap } = await import("./pdf-maps");
    return characterMap(filename);
  }
}

export async function openPdf(
  file: PdfBytes,
  signal: AbortSignal,
  password: (request: PasswordRequest) => void,
  failed: (error: unknown) => void,
): Promise<PDFDocumentProxy> {
  const pdf = await import("pdfjs-dist/legacy/build/pdf.mjs");
  const { default: workerUrl } = await import("pdfjs-dist/legacy/build/pdf.worker.min.mjs?url");
  signal.throwIfAborted();
  class Transport extends pdf.PDFDataRangeTransport {
    override requestDataRange(start: number, end: number) {
      void file
        .range(start, end)
        .then((data) => {
          if (!signal.aborted) this.onDataRange(start, data);
        })
        .catch(failed);
    }
  }
  const port =
    typeof Worker === "undefined" ? undefined : new Worker(workerUrl, { type: "module" });
  port?.addEventListener("error", failed);
  const worker = port && pdf.PDFWorker.create({ port, verbosity: 0 });
  const task = pdf.getDocument({
    worker,
    range: new Transport(file.size, file.bytes.slice(), true),
    rangeChunkSize: chunk,
    disableAutoFetch: true,
    disableStream: true,
    useWasm: false,
    wasmUrl: new URL(".", decoders[0]).href,
    useWorkerFetch: false,
    BinaryDataFactory: PdfResources,
    verbosity: 0,
  });
  signal.addEventListener(
    "abort",
    () => {
      void task
        .destroy()
        .catch(() => undefined)
        .finally(() => {
          worker?.destroy();
          port?.terminate();
        });
    },
    { once: true },
  );
  task.onPassword = (submit: PasswordRequest["submit"], reason: number) => {
    if (!signal.aborted)
      password({ submit, wrong: reason === pdf.PasswordResponses.INCORRECT_PASSWORD });
  };
  return task.promise;
}
