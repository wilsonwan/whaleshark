import { readdirSync, readFileSync, readlinkSync, statSync } from "node:fs";
import type { Socket } from "node:net";

const keptBytes = 4096;
const shownCharacters = 200;

/**
 * How `/proc/net` may write a local end: as IPv4, as IPv4 inside IPv6, and for UDP also with no
 * address, because a socket that is not connected has none.
 */
function kernelNames(protocol: "tcp" | "udp", address: string, port: number) {
  const plain = address.replace(/^::ffff:/, "");
  const host = plain
    .split(".")
    .toReversed()
    .map((part) => Number(part).toString(16).padStart(2, "0"))
    .join("");
  const end = `:${port.toString(16).padStart(4, "0")}`;
  const hosts = [host, `0000000000000000ffff0000${host}`];
  if (protocol === "udp") hosts.push("0".repeat(8), "0".repeat(32));
  return hosts.map((name) => (name + end).toUpperCase());
}

function socketInode(protocol: "tcp" | "udp", address: string, port: number, user: number) {
  const names = kernelNames(protocol, address, port);
  for (const table of [protocol, `${protocol}6`]) {
    const rows = readFileSync(`/proc/net/${table}`, "utf8").split("\n").slice(1);
    for (const row of rows) {
      const [, local = "", , , , , , uid, , inode] = row.trim().split(/\s+/);
      if (names.includes(local) && Number(uid) === user && inode !== "0") return inode;
    }
  }
  return undefined;
}

function processOf(inode: string, user: number) {
  for (const pid of readdirSync("/proc").filter((name) => /^\d+$/.test(name))) {
    try {
      if (statSync(`/proc/${pid}`).uid !== user) continue;
      for (const file of readdirSync(`/proc/${pid}/fd`)) {
        if (readlinkSync(`/proc/${pid}/fd/${file}`) === `socket:[${inode}]`) return Number(pid);
      }
    } catch {
      continue;
    }
  }
  return undefined;
}

function belongsTo(pid: number, ancestor: number): boolean {
  for (let at = pid; at > 1;) {
    if (at === ancestor) return true;
    const stat = readFileSync(`/proc/${at}/stat`, "utf8");
    at = Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]);
  }
  return false;
}

/** Names the program of this user that has the port open, or says that it is not known. */
export function programAt(protocol: "tcp" | "udp", address: string, port: number): string {
  const user = process.getuid?.();
  if (process.platform !== "linux" || user === undefined) return "not known on this system";
  try {
    const inode = socketInode(protocol, address, port, user);
    const pid = inode === undefined ? undefined : processOf(inode, user);
    if (pid === undefined) return "not known, or of another user";
    const name = readFileSync(`/proc/${pid}/comm`, "utf8").trim();
    const folder = readlinkSync(`/proc/${pid}/cwd`);
    const part = belongsTo(pid, process.pid) ? "part of this check" : "not part of this check";
    return `${name}, process ${pid} in ${folder}, ${part}`;
  } catch {
    return "gone before it could be read";
  }
}

interface Visit {
  at: number;
  protocol: "tcp" | "udp";
  from: string;
  program: string;
  sent: Buffer;
}

/** Everything that reaches the listeners of one page. */
export class Visits {
  /** When the page was shown, in milliseconds since the epoch. */
  shownAt: number | undefined;
  #page = "a page";
  #mark: string | undefined;
  #visits: Visit[] = [];

  /** `mark` is a random text in the address the page asks for, if its kind of address has room. */
  expect(page: string, mark: string | undefined): void {
    this.#page = page;
    this.#mark = mark;
  }

  tcp(socket: Socket): void {
    const { remoteAddress = "", remotePort = 0 } = socket;
    const visit = this.#add("tcp", remoteAddress, remotePort);
    socket.on("data", (data: Buffer) => {
      visit.sent = Buffer.concat([visit.sent, data]).subarray(0, keptBytes);
    });
  }

  udp(sent: Buffer, address: string, port: number): void {
    this.#add("udp", address, port).sent = sent.subarray(0, keptBytes);
  }

  #add(protocol: "tcp" | "udp", address: string, port: number): Visit {
    const visit: Visit = {
      at: Date.now(),
      protocol,
      from: `${address}:${port}`,
      program: programAt(protocol, address, port),
      sent: Buffer.alloc(0),
    };
    this.#visits.push(visit);
    return visit;
  }

  #whose({ sent }: Visit): string {
    if (this.#mark === undefined) return "The address of this page has no room for a mark.";
    if (sent.includes(this.#mark)) return "It carries the mark of this page, so the page sent it.";
    if (sent.length === 0) return "It sent nothing, so it carries no mark.";
    return "It does not carry the mark of this page.";
  }

  #since({ at }: Visit): string {
    if (this.shownAt === undefined) return "and the page was never shown";
    const passed = at - this.shownAt;
    return `${Math.abs(passed)} ms ${passed < 0 ? "before" : "after"} the page was shown`;
  }

  /** One line for the page and one for each visit. */
  report(): string {
    const lines = this.#visits.map((visit) => {
      const sent = visit.sent.toString("latin1").replace(/[^\x20-\x7e]/g, ".");
      return [
        `  ${new Date(visit.at).toISOString()}, ${this.#since(visit)}`,
        `${visit.protocol} from ${visit.from}`,
        `program: ${visit.program}`,
        `first bytes: ${JSON.stringify(sent.slice(0, shownCharacters))}. ${this.#whose(visit)}`,
      ].join("; ");
    });
    return [`${this.#page}: ${this.#visits.length} connections`, ...lines].join("\n");
  }
}
