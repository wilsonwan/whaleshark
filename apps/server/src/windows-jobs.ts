import type { SpawnOptions } from "node:child_process";
import { randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import { createConnection } from "node:net";
import type { Duplex } from "node:stream";
import { win32 } from "node:path";
import type { WindowsCalls } from "./windows-child.ts";

interface Koffi {
  load(name: string): { func(signature: string): (...args: unknown[]) => unknown };
  address(buffer: Buffer): bigint;
  sizeof(type: string): number;
}

const killOnJobClose = 0x2000;
const handleListAttribute = 0x20002;
const jobListAttribute = 0x2000d;
let native: WindowsCalls | undefined;

export function windowsJobs() {
  return (native ??= windowsBindings(createRequire(import.meta.url)("koffi") as Koffi));
}

// The Windows C runtime unescapes pairs of backslashes only before a quote.
function quote(word: string) {
  if (word && !/[\s"]/.test(word)) return word;
  return '"' + word.replace(/(\\*)"/g, '$1$1\\"').replace(/\\+$/, "$&$&") + '"';
}

// libuv supplies these variables from the parent when a Windows child environment omits them.
const inheritedVariables = new Set([
  "HOMEDRIVE",
  "HOMEPATH",
  "LOGONSERVER",
  "PATH",
  "SYSTEMDRIVE",
  "SYSTEMROOT",
  "TEMP",
  "USERDOMAIN",
  "USERNAME",
  "USERPROFILE",
  "WINDIR",
]);

export function windowsInput(
  command: string,
  args: readonly string[],
  options: SpawnOptions,
  parent: NodeJS.ProcessEnv = process.env,
) {
  const words = [options.argv0 ?? command, ...args];
  const line = (options.windowsVerbatimArguments ? words : words.map(quote)).join(" ");
  const variables = new Map<string, string>();
  if (options.env) {
    for (const key of Object.keys(parent)) {
      const name = key.toUpperCase();
      if (!inheritedVariables.has(name)) continue;
      const value = parent[key];
      if (value !== undefined) variables.set(name, name + "=" + value);
    }
  }
  for (const [key, value] of Object.entries(options.env ?? parent)) {
    if (value !== undefined) variables.set(key.toUpperCase(), key + "=" + value);
  }
  const env = [...variables.keys()].sort().map((name) => variables.get(name)!);
  const cwd = typeof options.cwd === "string" ? win32.resolve(options.cwd) : null;
  if ([command, line, cwd, ...env].some((value) => value?.includes("\0")))
    throw new Error("CreateProcessW failed: embedded NUL.");
  return {
    line: Buffer.from(line + "\0", "utf16le"),
    env: Buffer.from(env.join("\0") + "\0\0", "utf16le"),
    cwd,
  };
}

export function windowsBindings(
  ffi: Koffi,
  connect: (name: string) => Duplex = createConnection,
): WindowsCalls {
  const kernel = ffi.load("kernel32.dll");
  const call = (signature: string) =>
    kernel.func("uint32_t __stdcall " + signature) as (...args: unknown[]) => number;
  const handle = (signature: string) =>
    kernel.func("void * __stdcall " + signature) as (...args: unknown[]) => bigint | null;
  const lastError = call("GetLastError()");
  const createJob = handle("CreateJobObjectW(void *, void *)");
  const setJob = call("SetInformationJobObject(void *, int, void *, uint32_t)");
  const query = call("QueryInformationJobObject(void *, int, void *, uint32_t, void *)");
  const terminate = call("TerminateJobObject(void *, uint32_t)");
  const open = handle("OpenProcess(uint32_t, int, uint32_t)");
  const inside = call("IsProcessInJob(void *, void *, void *)");
  const times = call("GetProcessTimes(void *, void *, void *, void *, void *)");
  const closeHandle = call("CloseHandle(void *)");
  const resume = call("ResumeThread(void *)");
  const wait = call("WaitForSingleObject(void *, uint32_t)");
  const exit = call("GetExitCodeProcess(void *, void *)");
  const pipe = handle(
    "CreateNamedPipeW(str16, uint32_t, uint32_t, uint32_t, uint32_t, uint32_t, uint32_t, void *)",
  );
  const file = handle("CreateFileW(str16, uint32_t, uint32_t, void *, uint32_t, uint32_t, void *)");
  const init = call("InitializeProcThreadAttributeList(void *, uint32_t, uint32_t, void *)");
  const attribute = call(
    "UpdateProcThreadAttribute(void *, uint32_t, uintptr_t, void *, size_t, void *, void *)",
  );
  const dispose = kernel.func("void __stdcall DeleteProcThreadAttributeList(void *)");
  const create = call(
    "CreateProcessW(str16, void *, void *, void *, int, uint32_t, void *, str16, void *, void *)",
  );
  const width = ffi.sizeof("void *");
  const wide = width === 8;
  function read(buffer: Buffer, at: number) {
    return wide ? buffer.readBigUInt64LE(at) : BigInt(buffer.readUInt32LE(at));
  }
  function write(buffer: Buffer, at: number, value: bigint) {
    if (wide) buffer.writeBigUInt64LE(value, at);
    else buffer.writeUInt32LE(Number(value), at);
  }
  function failure(operation: string, code = lastError()) {
    const reason = new Error(operation + " failed with Windows error " + code);
    return code === 2 || code === 3 ? Object.assign(reason, { code: "ENOENT" }) : reason;
  }
  function close(value: bigint) {
    if (!closeHandle(value)) process.emitWarning(failure("CloseHandle"));
  }
  function handles(values: readonly bigint[]) {
    const list = Buffer.alloc(width * values.length);
    values.forEach((value, index) => write(list, index * width, value));
    return list;
  }

  function start(
    command: string,
    args: readonly string[],
    options: SpawnOptions,
    jobs: readonly bigint[],
    streams: bigint[],
  ) {
    const { line, env, cwd } = windowsInput(command, args, options);
    const size = Buffer.alloc(width);
    init(null, 2, 0, size);
    const bytes = Number(read(size, 0));
    if (!bytes) throw failure("InitializeProcThreadAttributeList");
    const list = Buffer.alloc(bytes);
    const inherited = handles(streams);
    const containment = handles(jobs);
    const descriptors = Buffer.alloc(4 + streams.length + inherited.length);
    if (!init(list, 2, 0, size)) throw failure("InitializeProcThreadAttributeList");
    try {
      // PROC_THREAD_ATTRIBUTE_HANDLE_LIST and JOB_LIST. Windows assigns jobs in array order.
      if (!attribute(list, 0, handleListAttribute, inherited, inherited.length, null, null))
        throw failure("UpdateProcThreadAttribute(HANDLE_LIST)");
      if (!attribute(list, 0, jobListAttribute, containment, containment.length, null, null))
        throw failure("UpdateProcThreadAttribute(JOB_LIST)");

      // STARTUPINFOEXW.lpReserved2 is the CRT's packed count, flags and handle table for fd 3.
      descriptors.writeUInt32LE(streams.length);
      streams.forEach(
        (_, i) =>
          (descriptors[4 + i] =
            Array.isArray(options.stdio) && options.stdio[i] === "ignore" ? 0x41 : 0x09),
      );
      inherited.copy(descriptors, 4 + streams.length);
      const info = Buffer.alloc(wide ? 112 : 72);
      info.writeUInt32LE(info.length);
      info.writeUInt32LE(0x101, wide ? 60 : 44);
      info.writeUInt16LE(descriptors.length, wide ? 66 : 50);
      write(info, wide ? 72 : 52, ffi.address(descriptors));
      inherited.copy(info, wide ? 80 : 56, 0, 3 * width);
      write(info, info.length - width, ffi.address(list));
      const result = Buffer.alloc(2 * width + 8);
      // CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT | CREATE_UNICODE_ENVIRONMENT | CREATE_SUSPENDED
      if (!create(command, line, null, null, 1, 0x08080404, env, cwd, info, result))
        throw failure("CreateProcessW");
      return {
        process: read(result, 0),
        thread: read(result, width),
        pid: result.readUInt32LE(2 * width),
      };
    } finally {
      dispose(list);
      // The attribute list and STARTUPINFOEXW retain raw pointers through CreateProcessW.
      inherited.fill(0);
      containment.fill(0);
      descriptors.fill(0);
    }
  }

  return {
    createJob() {
      const job = createJob(null, null);
      if (!job) throw failure("CreateJobObjectW");
      return job;
    },
    killOnClose(job) {
      const limits = Buffer.alloc(wide ? 144 : 112);
      limits.writeUInt32LE(killOnJobClose, 16);
      if (!setJob(job, 9, limits, limits.length)) throw failure("SetInformationJobObject");
    },
    suspend(command, args, options, jobs) {
      const security = Buffer.alloc(3 * width);
      security.writeUInt32LE(security.length);
      security.writeUInt32LE(1, 2 * width);
      const streams: bigint[] = [];
      const pipes: (Duplex | null)[] = [];
      try {
        for (const mode of Array.isArray(options.stdio)
          ? options.stdio
          : ["pipe", "pipe", "pipe"]) {
          const name = "\\\\.\\pipe\\whaleshark-" + randomUUID();
          const ignore = mode === "ignore";
          const value = ignore
            ? file("NUL", 0xc0000000, 3, security, 3, 0, null)
            : pipe(name, 0x80003, 8, 1, 65536, 65536, 0, security);
          if (!value || BigInt.asIntN(width * 8, value) === -1n)
            throw failure(ignore ? "CreateFileW" : "CreateNamedPipeW");
          streams.push(value);
          pipes.push(ignore ? null : connect(name).on("error", () => {}));
        }
        return { ...start(command, args, options, jobs, streams), pipes };
      } catch (error) {
        for (const pipe of pipes) pipe?.destroy();
        throw error;
      } finally {
        for (const stream of streams) close(stream);
      }
    },
    resume(thread) {
      if (resume(thread) === 0xffffffff) throw failure("ResumeThread");
    },
    exitCode(process) {
      const status = wait(process, 0);
      if (status === 258) return;
      if (status !== 0) throw failure("WaitForSingleObject");
      const code = Buffer.alloc(4);
      if (!exit(process, code)) throw failure("GetExitCodeProcess");
      return code.readUInt32LE();
    },
    query(job, capacity) {
      const buffer = Buffer.alloc(8 + width * capacity);
      if (!query(job, 3, buffer, buffer.length, null)) {
        const code = lastError();
        if (code === 234 || code === 122) return;
        throw failure("QueryInformationJobObject", code);
      }
      const count = buffer.readUInt32LE(4);
      if (buffer.readUInt32LE() > count || count > capacity) return;
      return Array.from({ length: count }, (_, i) => Number(read(buffer, 8 + i * width)));
    },
    memberStart(job, pid) {
      const process = open(0x1000, 0, pid);
      if (!process) {
        const code = lastError();
        if (code === 87) return;
        throw failure("OpenProcess", code);
      }
      try {
        const member = Buffer.alloc(4);
        if (!inside(process, job, member)) throw failure("IsProcessInJob");
        if (!member.readUInt32LE()) return;
        const created = Buffer.alloc(8);
        if (!times(process, created, Buffer.alloc(8), Buffer.alloc(8), Buffer.alloc(8)))
          throw failure("GetProcessTimes");
        return created.readBigUInt64LE();
      } finally {
        close(process);
      }
    },
    terminate(job) {
      if (!terminate(job, 1)) throw failure("TerminateJobObject");
    },
    close,
  };
}
