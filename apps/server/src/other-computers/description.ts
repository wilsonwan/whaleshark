import type { BuiltInSsh } from "../phones/built-in-ssh.ts";
import {
  listedComputerSchema,
  maxComputerAddresses,
  maxHostKeys,
  maxMachineNameLength,
  phoneSshPort,
  sameComputer,
  type HostKey,
  type ListedComputer,
  type ParsedParams,
} from "@whaleshark/protocol";
import { osReason } from "../exit.ts";
import { ownNetwork } from "../phones/addresses.ts";
import { sameKey, type Reachable } from "../phones/code.ts";
import { outsideAddress, type ReachedAt } from "../phones/outside.ts";
import { sshCommand } from "../phones/problems.ts";
import type { Ssh, SshServer } from "../phones/ssh.ts";
import type { SessionClock } from "../timeline.ts";

const recentMs = 60_000;
const staleMs = 60 * 60_000;
/** The time between two looks at the addresses of this computer, while someone is told of them. */
const watchMs = 5_000;

type Door = ParsedParams<"computers.door">["door"];

type Closed = "no-ssh" | "no-address" | "windows";
type Where = { addresses: ListedComputer["addresses"]; hostKeys: HostKey[] } | { closed: Closed };

export interface DescriptionOptions {
  builtInSsh?: BuiltInSsh | undefined;
  id: string;
  /** Undefined for one that no other device could sign in as. */
  user: string | undefined;
  /** As people see the computer. */
  shown: () => { name: string; icon?: string | undefined };
  ssh: Pick<Ssh, "find" | "scan" | "reachable">;
  outside: { readonly list: readonly ReachedAt[]; add(reached: ReachedAt): boolean };
  /** Whether this is the Linux of a Windows computer. */
  inWindows: boolean;
  clock: SessionClock;
  log: (line: string) => void;
  /** The text of `/etc/os-release`. */
  osRelease: () => string;
  /** Differs after the computer's own addresses changed. */
  network?: () => string;
}

/** Finds out how other devices reach this computer, and tells each change of it. */
export class ComputerDescription {
  readonly #options: DescriptionOptions;
  readonly #followers = new Set<(computer: ListedComputer | null) => void>();
  readonly #stop = new AbortController();
  #where: Where | undefined;
  #current: ListedComputer | null = null;
  #door: Door | undefined;
  #looked: { at: number; network: string } | undefined;
  #looking: Promise<void> | undefined;
  #again = false;
  #watch: unknown;

  constructor(options: DescriptionOptions) {
    this.#options = options;
  }

  get current(): ListedComputer | null {
    return this.#current;
  }

  follow(changed: (computer: ListedComputer | null) => void): () => void {
    this.#followers.add(changed);
    if (this.#followers.size === 1) this.#watchNetwork();
    return () => {
      this.#followers.delete(changed);
      if (!this.#followers.size) this.#options.clock.clearTimeout(this.#watch);
    };
  }

  /** Looks again when what is known may be out of date. A follower hears what changed. */
  refresh(): void {
    if (!this.#isStale()) return;
    this.#look();
  }

  reached(reached: ReachedAt): void {
    if (this.#options.outside.add(reached)) this.#look();
  }

  door(door: Door): void {
    if (JSON.stringify(door) === JSON.stringify(this.#door)) return;
    this.#door = door;
    if (this.#options.builtInSsh) this.#options.builtInSsh.door = door;
    this.#look();
  }

  shownChanged(): void {
    this.#tell();
  }

  stop(): void {
    this.#stop.abort();
    this.#options.clock.clearTimeout(this.#watch);
    this.#followers.clear();
  }

  /** This computer's own SSH server, at the port at which other devices know it. */
  async sshServer(signal: AbortSignal): Promise<SshServer | "blocked" | undefined> {
    if (this.#options.builtInSsh) return this.#options.builtInSsh.endpoint;
    const door = this.#options.inWindows ? this.#door : undefined;
    if (door === null) return undefined;
    return this.#options.ssh.find(door ? phoneSshPort : undefined, signal);
  }

  /** Resolves once no look is under way. */
  async settled(): Promise<void> {
    while (this.#looking) await this.#looking;
  }

  /** Computers and phones that are connected hear at once where this one is after it moved. */
  #watchNetwork(): void {
    this.#watch = this.#options.clock.setTimeout(() => {
      if (this.#looked && this.#network() !== this.#looked.network) this.#look();
      this.#watchNetwork();
    }, watchMs);
  }

  #network(): string {
    if (this.#options.builtInSsh) return JSON.stringify(this.#options.builtInSsh.addresses);
    return (this.#options.network ?? ownNetwork)();
  }

  #isStale(): boolean {
    if (!this.#looked) return true;
    const age = this.#options.clock.now() - this.#looked.at;
    const answered = this.#where && "addresses" in this.#where;
    return (
      (!answered && age >= recentMs) || age > staleMs || this.#network() !== this.#looked.network
    );
  }

  #look(): void {
    if (this.#stop.signal.aborted) return;
    if (this.#looking) {
      this.#again = true;
      return;
    }
    this.#looked = { at: this.#options.clock.now(), network: this.#network() };
    this.#looking = this.#find(this.#stop.signal)
      .then((where) => {
        if (where) this.#where = where;
        this.#tell();
      })
      .catch((error: unknown) => {
        if (!this.#stop.signal.aborted)
          this.#options.log(`Could not see how to reach this computer: ${osReason(error)}`);
      })
      .finally(() => {
        this.#looking = undefined;
        if (!this.#again) return;
        this.#again = false;
        this.#look();
      });
  }

  async #find(signal: AbortSignal): Promise<Where | undefined> {
    const { ssh, inWindows, outside, builtInSsh } = this.#options;
    if (builtInSsh) {
      const key = builtInSsh.publicKey;
      return key ? { addresses: builtInSsh.addresses, hostKeys: [key] } : { closed: "windows" };
    }
    const door = inWindows ? this.#door : undefined;
    if (door === null) return { closed: "windows" };
    const server = await this.sshServer(signal);
    if (server === "blocked") return undefined;
    if (!server) return door ? { closed: "windows" } : inWindows ? undefined : { closed: "no-ssh" };
    const own = await ssh.scan(server, signal);
    if (own === "missing" || !own.length) return undefined;
    if (door)
      return {
        addresses: door.addresses.map((address) => ({ address, port: door.port })),
        hostKeys: own.slice(0, maxHostKeys),
      };
    const local = inWindows ? [] : await ssh.reachable(server.port, signal);
    const others = outside.list.flatMap((reached) => outsideAddress(reached, local, own));
    const reachable = [
      ...local.filter(({ tailnet }) => tailnet),
      ...others,
      ...local.filter(({ tailnet }) => !tailnet),
    ].slice(0, maxComputerAddresses);
    if (!reachable.length) return inWindows ? undefined : { closed: "no-address" };
    return {
      addresses: reachable.map(({ address, port }) => ({ address, port })),
      hostKeys: everyKey(reachable),
    };
  }

  #describe(): ListedComputer | null {
    const { id, user, shown } = this.#options;
    if (!this.#where || user === undefined) return null;
    const { name: given, icon } = shown();
    const name = plainName(given);
    const where =
      "closed" in this.#where
        ? { addresses: [], hostKeys: [], closed: this.#closedText(this.#where.closed, name) }
        : this.#where;
    const read = listedComputerSchema.safeParse({
      id,
      name,
      ...(icon && { icon }),
      user,
      ...where,
    });
    return read.success ? read.data : null;
  }

  #closedText(closed: Closed, given: string): string {
    const name = given.length > 60 ? "This computer" : given;
    if (this.#options.builtInSsh)
      return `${name} could not start its SSH listener. Check the Whaleshark server log there.`;
    if (closed === "windows")
      return `${name} lets no other device in yet. Open Whaleshark there and choose Add a phone in Connections.`;
    if (closed === "no-address")
      return `${name} has no address that another device can reach. Connect it to your network or to Tailscale.`;
    const command = sshCommand(this.#options.osRelease());
    return command
      ? `${name} has no SSH server running. Run this there: ${command}`
      : `${name} has no SSH server running. Install and start OpenSSH there.`;
  }

  #tell(): void {
    const next = this.#describe();
    const before = this.#current;
    if (next === before || (next && before && sameComputer(next, before))) return;
    this.#current = next;
    for (const follower of this.#followers) follower(next);
  }
}

function everyKey(reachable: readonly Reachable[]): HostKey[] {
  const keys: HostKey[] = [];
  for (const { keys: shown } of reachable)
    for (const key of shown) if (!keys.some((one) => sameKey(one, key))) keys.push({ ...key });
  return keys.slice(0, maxHostKeys);
}

function plainName(text: string): string {
  const line = text
    .replace(/[\p{Cc}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/[\p{C}\p{Default_Ignorable_Code_Point}]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
  return Array.from(line).slice(0, maxMachineNameLength).join("").trim() || "Computer";
}
