import { gzipSync } from "node:zlib";

export interface TarEntry {
  name: string;
  /** Splits the name into the ustar prefix and name fields at its last slash. */
  prefixed?: boolean;
  type?: "file" | "folder" | "link";
  content?: Buffer | string;
}

function put(header: Buffer, text: string, start: number, length: number): void {
  Buffer.from(text, "utf8").copy(header, start, 0, length);
}

function headerOf(entry: TarEntry, size: number): Buffer {
  const header = Buffer.alloc(512);
  const cut = entry.prefixed ? entry.name.lastIndexOf("/") : -1;
  put(header, cut === -1 ? entry.name : entry.name.slice(cut + 1), 0, 100);
  if (cut !== -1) put(header, entry.name.slice(0, cut), 345, 155);
  put(header, "0000644\0", 100, 8);
  put(header, `${size.toString(8).padStart(11, "0")}\0`, 124, 12);
  put(header, { file: "0", folder: "5", link: "2" }[entry.type ?? "file"], 156, 1);
  put(header, "ustar\u000000", 257, 8);
  return header;
}

/** A gzipped ustar archive of the entries, in order. */
export function tgzOf(entries: readonly TarEntry[]): Buffer {
  const blocks: Buffer[] = [];
  for (const entry of entries) {
    const content = Buffer.from(entry.content ?? "");
    blocks.push(headerOf(entry, content.length), content);
    blocks.push(Buffer.alloc((512 - (content.length % 512)) % 512));
  }
  blocks.push(Buffer.alloc(1024));
  return gzipSync(Buffer.concat(blocks));
}
