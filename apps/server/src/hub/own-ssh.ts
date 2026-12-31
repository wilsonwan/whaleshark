import { userInfo } from "node:os";
import { listedUserSchema, maxComputerAddresses } from "@whaleshark/protocol";
import type { OwnLine } from "../phones/key-lines.ts";
import type { PhonesOptions } from "../phones/phones.ts";
import { systemSsh } from "../phones/ssh.ts";
import { admitProblem, type AdmitProblem } from "./admit-problems.ts";

export type Account = Pick<PhonesOptions, "home" | "program" | "ssh" | "user" | "builtInSsh">;

/** How another computer gets to the SSH server of this one. */
interface OwnSsh {
  user: string;
  /** Best first, and empty when no other computer can reach it by itself. */
  addresses: { address: string; port: number }[];
  /** Says why the SSH server does not take the key of a line that is there now. */
  accepts: (line: string | OwnLine) => Promise<AdmitProblem | undefined>;
}

const problemOf = (account: Account, name: string, reached?: string) =>
  admitProblem(name, account.user ?? userInfo().username, account.home, reached);

/** Looks for the SSH server of this computer, or says what keeps other computers from using it. */
export async function findOwnSsh(
  account: Account,
  name: string,
  signal: AbortSignal,
  reached?: string,
): Promise<AdmitProblem | OwnSsh> {
  const builtIn = account.builtInSsh;
  if (builtIn) {
    const unavailable = {
      message: "Whaleshark could not start its SSH listener on this computer.",
    };
    if (!builtIn.endpoint) return unavailable;
    return {
      user: builtIn.user,
      addresses: builtIn.addresses,
      accepts: async () => (builtIn.endpoint ? undefined : unavailable),
    };
  }
  const ssh = account.ssh ?? systemSsh;
  const user = account.user ?? userInfo().username;
  const problem = problemOf(account, name, reached);
  if (!listedUserSchema.safeParse(user).success) return problem("user");
  const server = await ssh.find(undefined, signal);
  if (!server) return problem("no-ssh");
  if (server === "blocked") return problem("blocked");
  if (!server.software.startsWith("OpenSSH_")) return problem("not-openssh");
  const own = await ssh.scan(server, signal);
  if (own === "missing") return problem("no-keyscan");
  if (!own.length) return problem("blocked");
  const reachable = await ssh.reachable(server.port, signal);
  return {
    user,
    addresses: [...reachable]
      .sort((a, b) => Number(b.tailnet) - Number(a.tailnet))
      .slice(0, maxComputerAddresses)
      .map(({ address, port }) => ({ address, port })),
    accepts: async (line) => {
      if (typeof line !== "string") return problem("refused");
      const taken = await ssh.accepts(server, own, user, line, signal);
      return taken === "accepted" || taken === "unknown" ? undefined : problem(taken);
    },
  };
}

export const noAddress = (account: Account, name: string): AdmitProblem =>
  problemOf(account, name)("no-address");
