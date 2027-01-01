import { hostPathKind } from "@whaleshark/protocol";

// FileRenameInformation opens its target directory for writing without sharing DELETE.
// Handles on that directory must share writes and must not hold DELETE during the move.
export const worktreeShare = {
  inspect: 7,
  read: 7,
  remove: 1,
  create: 3,
  checkout: 3,
  restore: 3,
} as const;
type Access = keyof typeof worktreeShare;

export interface WorktreeEntry {
  readonly kind: "directory" | "file" | "link" | "unknown";
  readonly identity: string;
  readonly change: string;
  names(): Iterable<string>;
  open(name: string, access: Access): WorktreeEntry;
  read(buffer: Buffer): number;
  move(parent: WorktreeEntry, name: string): void;
  removeEmpty(): void;
  /** Repeated closes are harmless. */
  close(): void;
}

export interface WorktreeFiles {
  /** Each path component is opened relative to its parent without following a reparse point.
   * "remove" and "checkout" request DELETE and exclude renames until close.
   * "remove" also excludes writers. */
  open(path: string, access: Access): WorktreeEntry;
}

function windowsApi() {
  const { dlopen, getRawPointer } = process.getBuiltinModule("node:ffi");
  const { functions, lib } = dlopen("ntdll.dll", {
    NtCreateFile: {
      return: "u32",
      arguments: ["ptr", "u32", "ptr", "ptr", "ptr", "u32", "u32", "u32", "u32", "ptr", "u32"],
    },
    NtQueryInformationFile: { return: "u32", arguments: ["ptr", "ptr", "ptr", "u32", "u32"] },
    NtQueryDirectoryFile: {
      return: "u32",
      arguments: ["ptr", "ptr", "ptr", "ptr", "ptr", "ptr", "u32", "u32", "u8", "ptr", "u8"],
    },
    NtSetInformationFile: { return: "u32", arguments: ["ptr", "ptr", "ptr", "u32", "u32"] },
    NtReadFile: {
      return: "u32",
      arguments: ["ptr", "ptr", "ptr", "ptr", "ptr", "ptr", "u32", "ptr", "ptr"],
    },
    NtClose: { return: "u32", arguments: ["ptr"] },
  });
  return { ...functions, getRawPointer, lib };
}

let api: ReturnType<typeof windowsApi> | undefined;

function checked(status: number) {
  if (status === 0) return;
  const code =
    status === 0xc0000034 || status === 0xc000003a
      ? "ENOENT"
      : status === 0xc0000043 || status === 0xc0000054 || status === 0xc0000056
        ? "EBUSY"
        : status === 0xc0000022 || status === 0xc0000121
          ? "EACCES"
          : "EIO";
  throw Object.assign(new Error("Windows file operation failed (" + status.toString(16) + ")"), {
    code,
  });
}

function component(name: string) {
  if (!name || /[/\\:\0]/.test(name) || name === "." || name === "..")
    throw new Error("Expected one file name");
  return name;
}

// SYNCHRONIZE | FILE_READ_ATTRIBUTES, DELETE for probes and directory creation rights for recovery.
export function worktreeAccessMask(access: Access) {
  const remove = access === "remove" || access === "checkout";
  return (
    0x100080 |
    (remove ? 0x10000 : 0) |
    (access === "inspect" ? 0 : 1) |
    (access === "create" ? 6 : 0)
  );
}

// 64-bit NT structures. OBJECT_ATTRIBUTES points to a UNICODE_STRING and its UTF-16 bytes.
// Keeping them in one buffer passed to NtCreateFile keeps all three alive during the call.
function openHandle(parent: bigint, name: string, access: Access) {
  const nt = (api ??= windowsApi());
  const bytes = Buffer.from(name, "utf16le");
  const attributes = Buffer.alloc(64 + bytes.length);
  const address = nt.getRawPointer(attributes);
  attributes.writeUInt32LE(48);
  attributes.writeBigUInt64LE(parent, 8);
  attributes.writeBigUInt64LE(address + 48n, 16);
  attributes.writeUInt32LE(0x40, 24);
  attributes.writeUInt16LE(bytes.length, 48);
  attributes.writeUInt16LE(bytes.length, 50);
  attributes.writeBigUInt64LE(address + 64n, 56);
  bytes.copy(attributes, 64);
  const handle = Buffer.alloc(8);
  const create = access === "create";
  // FILE_OPEN_REPARSE_POINT and FILE_SYNCHRONOUS_IO_NONALERT.
  // FILE_CREATE never replaces an existing entry.
  checked(
    nt.NtCreateFile(
      handle,
      worktreeAccessMask(access),
      attributes,
      Buffer.alloc(16),
      null,
      0,
      worktreeShare[access],
      create ? 2 : 1,
      0x200020 | (create ? 1 : 0),
      null,
      0,
    ),
  );
  return handle.readBigUInt64LE();
}

class Entry implements WorktreeEntry {
  readonly kind: WorktreeEntry["kind"];
  readonly identity: string;
  readonly change: string;
  #handle: bigint;
  #nt: ReturnType<typeof windowsApi>;

  constructor(parent: bigint, name: string, access: Access) {
    this.#handle = openHandle(parent, name, access);
    this.#nt = api!;
    try {
      const info = (kind: number, length: number) => {
        const data = Buffer.alloc(length);
        checked(
          this.#nt.NtQueryInformationFile(this.#handle, Buffer.alloc(16), data, length, kind),
        );
        return data;
      };
      // FileAttributeTagInformation, FileIdInformation and FileBasicInformation.ChangeTime.
      const attributes = info(35, 8);
      const flags = attributes.readUInt32LE();
      const tag = attributes.readUInt32LE(4);
      this.kind =
        flags & 0x400
          ? tag === 0xa000000c || tag === 0xa0000003
            ? "link"
            : "unknown"
          : flags & 0x10
            ? "directory"
            : "file";
      this.identity = info(59, 24).toString("hex");
      this.change = info(4, 40).subarray(24, 32).toString("hex");
    } catch (error) {
      this.close();
      throw error;
    }
  }

  open(name: string, access: Access) {
    if (this.kind !== "directory") throw new Error("Expected a directory");
    return new Entry(this.#handle, component(name), access);
  }

  *names() {
    if (this.kind !== "directory") throw new Error("Expected a directory");
    const data = Buffer.alloc(65536);
    const io = Buffer.alloc(16);
    let restart = 1;
    for (;;) {
      // FileNamesInformation returns a chain of byte offsets and length-prefixed UTF-16 names.
      const status = this.#nt.NtQueryDirectoryFile(
        this.#handle,
        null,
        null,
        null,
        io,
        data,
        data.length,
        12,
        0,
        null,
        restart,
      );
      if (status === 0x80000006) return;
      checked(status);
      restart = 0;
      let offset = 0;
      for (;;) {
        const next = data.readUInt32LE(offset);
        const size = data.readUInt32LE(offset + 8);
        const name = data.toString("utf16le", offset + 12, offset + 12 + size);
        if (name !== "." && name !== "..") yield component(name);
        if (!next) break;
        offset += next;
      }
    }
  }

  read(buffer: Buffer) {
    if (this.kind !== "file") throw new Error("Expected a file");
    const io = Buffer.alloc(16);
    const status = this.#nt.NtReadFile(
      this.#handle,
      null,
      null,
      null,
      io,
      buffer,
      buffer.length,
      null,
      null,
    );
    if (status === 0xc0000011) return 0;
    checked(status);
    return Number(io.readBigUInt64LE(8));
  }

  move(parent: WorktreeEntry, name: string) {
    if (!(parent instanceof Entry) || parent.kind !== "directory")
      throw new Error("Expected a directory");
    // FileRenameInformation with ReplaceIfExists false and a handle-relative destination.
    const bytes = Buffer.from(component(name), "utf16le");
    const info = Buffer.alloc(24 + bytes.length);
    info.writeBigUInt64LE(parent.#handle, 8);
    info.writeUInt32LE(bytes.length, 16);
    bytes.copy(info, 20);
    checked(this.#nt.NtSetInformationFile(this.#handle, Buffer.alloc(16), info, info.length, 10));
  }

  removeEmpty() {
    if (this.kind !== "directory") throw new Error("Expected a directory");
    this.remove();
  }

  remove() {
    // FileDispositionInformationEx with DELETE | POSIX_SEMANTICS. Windows requires an empty folder.
    checked(
      this.#nt.NtSetInformationFile(
        this.#handle,
        Buffer.alloc(16),
        Buffer.from([3, 0, 0, 0]),
        4,
        64,
      ),
    );
  }

  close() {
    if (this.#handle) this.#nt.NtClose(this.#handle);
    this.#handle = 0n;
  }
}

function openEntry(path: string, access: Access) {
  const drive = path.replaceAll("/", "\\").replace(/^\\\\\?\\/, "");
  if (hostPathKind(drive) !== "drive") throw new Error("Expected a local drive");
  const parts = drive.slice(3).split("\\").filter(Boolean);
  let entry = new Entry(0n, "\\??\\" + drive.slice(0, 3), parts.length ? "inspect" : access);
  for (const [index, name] of parts.entries()) {
    const parent = entry;
    try {
      entry = parent.open(name, index === parts.length - 1 ? access : "inspect");
    } finally {
      parent.close();
    }
  }
  return entry;
}

export const windowsWorktreeFiles: WorktreeFiles = { open: openEntry };

export async function removeCacheEntry(
  path: string,
  kind: "directory" | "link" | "file",
  check: () => Promise<void>,
) {
  const entry = openEntry(path, "remove");
  try {
    if (entry.kind !== kind) throw new Error("Unexpected cache entry");
    await check();
    entry.remove();
  } finally {
    entry.close();
  }
}
