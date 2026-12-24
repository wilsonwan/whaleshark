import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const restriction = "/proc/sys/kernel/apparmor_restrict_unprivileged_userns";

/** Gives Tailscale a network that looks usable and leads nowhere, then drops every right again. */
const setUp = [
  "set -e",
  "ip link set lo up",
  "ip link add eth0 type dummy",
  "ip address add 10.9.0.1/24 dev eth0",
  "ip link set eth0 up",
  "ip route add default via 10.9.0.2",
  'user="$1"; group="$2"; shift 2',
  'exec unshare --user --map-user="$user" --map-group="$group" -- "$@"',
].join("\n");

export function isolatedArgs(command: readonly string[], user: number, group: number): string[] {
  return ["-rn", "--", "sh", "-c", setUp, "sh", String(user), String(group), ...command];
}

interface Options {
  cwd: string;
  env: NodeJS.ProcessEnv;
}

/** Runs a command as this user in a network of its own, from which nothing can be reached. */
export function runIsolated(command: readonly string[], { cwd, env }: Options): void {
  if (existsSync(restriction) && readFileSync(restriction, "utf8").trim() === "1") {
    if (process.env.GITHUB_ACTIONS !== "true")
      throw new Error(
        `This system lets no user make a network of its own, which the tests need. See ${restriction}.`,
      );
    execFileSync("sudo", ["sysctl", "-qw", "kernel.apparmor_restrict_unprivileged_userns=0"]);
  }
  const [user, group] = [process.getuid?.(), process.getgid?.()];
  if (user === undefined || group === undefined) throw new Error("Expected Linux");
  execFileSync("unshare", isolatedArgs(command, user, group), { cwd, env, stdio: "inherit" });
}
