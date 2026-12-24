import { dlopen, getRawPointer } from "node:ffi";

/** The numbers of these calls for each processor. `links` are `readlink` and `readlinkat`. */
const calls = {
  x64: {
    fcntl: 72,
    ioctl: 16,
    prctl: 157,
    getsockopt: 55,
    mprotect: 10,
    mmap: 9,
    links: [89, 267],
  },
  arm64: {
    fcntl: 25,
    ioctl: 29,
    prctl: 167,
    getsockopt: 209,
    mprotect: 226,
    mmap: 222,
    links: [78],
  },
} as const;
/** `F_DUPFD`, `F_GETFD`, `F_SETFD`, `F_GETFL`, `F_SETFL` and `F_DUPFD_CLOEXEC`. */
const fcntlCommands = [0, 1, 2, 3, 4, 1030];
/** `TCGETS`, `TIOCGWINSZ`, `FIONREAD`, `FIONBIO`, `FIONCLEX`, `FIOCLEX` and `TCGETS2`. */
const ioctlCommands = [0x5401, 0x5413, 0x541b, 0x5421, 0x5450, 0x5451, 0x802c542a];
/** `PR_SET_NAME`, `PR_GET_NAME`, `PR_GET_NO_NEW_PRIVS` and `PR_SET_VMA`. */
const prctlCommands = [15, 16, 39, 0x53564d41];
/** `SO_TYPE`, `SO_ERROR`, `SO_ACCEPTCONN`, `SO_PROTOCOL` and `SO_DOMAIN`. */
const socketOptions = [3, 4, 30, 38, 39];
const socketType = 3;
const receiveBuffer = 8;
const setOwner = 8;
const setAsync = 0x5452n;
const getDumpable = 3;
/** `MAP_PRIVATE` and `MAP_ANONYMOUS`. */
const privateMemory = 0x22;
const getFlags = 3;
const setNoNewPrivileges = 38;
const setSeccomp = 22;
const filterMode = 2n;
const mayWriteAndRun = 6;
const mayRun = 4;

const load = 0x20;
const and = 0x54;
const jumpIfEqual = 0x15;
const give = 0x06;
const allow = 0x7fff0000;
/** Fails the call with `EPERM`. */
const refuse = 0x00050000 + 1;
/** Where the kernel shows a filter the number of the call, and the low half of its arguments. */
const callAt = 0;
const argumentAt = (index: number) => 16 + index * 8;

type Step = readonly [code: number, value: number, ifTrue?: number, ifFalse?: number];

/** Allows only these commands of a call. */
function only(call: number, argument: number, commands: readonly number[]): Step[] {
  return [
    [load, callAt],
    [jumpIfEqual, call, 0, commands.length + 3],
    [load, argumentAt(argument)],
    ...commands.map((command, index): Step => [jumpIfEqual, command, commands.length - index, 0]),
    [give, refuse],
    [give, allow],
  ];
}

/** Refuses a call whatever it asks for. */
const never = (call: number): Step[] => [
  [load, callAt],
  [jumpIfEqual, call, 0, 1],
  [give, refuse],
];

/** Refuses a call that asks for memory with all of these rights. */
function without(call: number, rights: number): Step[] {
  return [
    [load, callAt],
    [jumpIfEqual, call, 0, 5],
    [load, argumentAt(2)],
    [and, rights],
    [jumpIfEqual, rights, 0, 1],
    [give, refuse],
    [give, allow],
  ];
}

function filterOf(numbers: (typeof calls)["x64" | "arm64"]): Buffer {
  const steps: Step[] = [
    ...numbers.links.flatMap(never),
    ...only(numbers.fcntl, 1, fcntlCommands),
    ...only(numbers.ioctl, 1, ioctlCommands),
    ...only(numbers.prctl, 0, prctlCommands),
    ...only(numbers.getsockopt, 2, socketOptions),
    ...without(numbers.mprotect, mayRun),
    ...without(numbers.mmap, mayWriteAndRun),
    [give, allow],
  ];
  const bytes = Buffer.alloc(steps.length * 8);
  for (const [index, [code, value, ifTrue = 0, ifFalse = 0]] of steps.entries()) {
    bytes.writeUInt16LE(code, index * 8);
    bytes[index * 8 + 2] = ifTrue;
    bytes[index * 8 + 3] = ifFalse;
    bytes.writeUInt32LE(value, index * 8 + 4);
  }
  return bytes;
}

function fail(what: string): never {
  process.stderr.write(`The guest program was not kept in: ${what}\n`);
  process.exit(1);
}

/** Puts this process, and whatever it becomes, behind the filter. */
function closeIn(): void {
  const numbers = process.arch === "x64" || process.arch === "arm64" ? calls[process.arch] : null;
  if (!numbers) return fail(`no filter for ${process.arch}`);
  const { functions } = dlopen(null, {
    prctl: { arguments: ["i32", "u64", "u64", "u64", "u64"], return: "i32" },
    fcntl: { arguments: ["i32", "i32", "i32"], return: "i32" },
    ioctl: { arguments: ["i32", "u64", "u64"], return: "i32" },
    getsockopt: { arguments: ["i32", "i32", "i32", "u64", "u64"], return: "i32" },
    readlink: { arguments: ["u64", "u64", "u64"], return: "i64" },
    readlinkat: { arguments: ["i32", "u64", "u64", "u64"], return: "i64" },
    mprotect: { arguments: ["u64", "u64", "i32"], return: "i32" },
    mmap: { arguments: ["u64", "u64", "i32", "i32", "i32", "i64"], return: "i64" },
  });
  const self = Buffer.from("/proc/self/exe\0");
  const target = Buffer.alloc(16);
  const zero = Buffer.alloc(4);
  const length = Buffer.alloc(4);
  const option = (name: number) => {
    length.writeUInt32LE(4);
    return functions.getsockopt(0, 1, name, getRawPointer(zero), getRawPointer(length));
  };
  /** Each works on every computer until the filter refuses it. */
  const refused = {
    fcntl: () => functions.fcntl(0, setOwner, 0),
    ioctl: () => functions.ioctl(0, setAsync, getRawPointer(zero.fill(0))),
    prctl: () => functions.prctl(getDumpable, 0n, 0n, 0n, 0n),
    readlink: () => Number(functions.readlink(getRawPointer(self), getRawPointer(target), 16n)),
    readlinkat: () =>
      Number(functions.readlinkat(0, getRawPointer(self), getRawPointer(target), 16n)),
    mprotect: () => functions.mprotect(0n, 0n, mayRun),
  };
  for (const [name, call] of Object.entries(refused)) if (call() === -1) fail(`no try of ${name}`);
  const isSocket = option(socketType) === 0;
  const filter = filterOf(numbers);
  const program = Buffer.alloc(16);
  program.writeUInt16LE(filter.length / 8, 0);
  program.writeBigUInt64LE(getRawPointer(filter), 8);
  if (functions.prctl(setNoNewPrivileges, 1n, 0n, 0n, 0n) !== 0) fail("privileges");
  if (functions.prctl(setSeccomp, filterMode, getRawPointer(program), 0n, 0n) !== 0) fail("filter");
  if (functions.fcntl(0, getFlags, 0) === -1) fail("the filter refuses too much");
  for (const [name, call] of Object.entries(refused)) if (call() !== -1) fail(`${name} is open`);
  if (isSocket && (option(socketType) !== 0 || option(receiveBuffer) !== -1))
    fail("getsockopt is open");
  if (functions.mmap(0n, 4096n, mayWriteAndRun, privateMemory, -1, 0n) !== -1n)
    fail("mmap is open");
}

const [, , program = "", ...args] = process.argv;
closeIn();
process.execve?.(program, [program, ...args], {});
fail("the program did not start");
