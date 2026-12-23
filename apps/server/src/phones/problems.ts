import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import type { PairingRefusal } from "@whaleshark/protocol";

export type Refusal = Omit<PairingRefusal, "state">;

function readable(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

/** The command that turns the SSH server on, for the systems it is known for. */
export function sshCommand(osRelease: string): string | undefined {
  const words = (name: string) =>
    new RegExp(`^${name}=["']?([^"'\n]*)`, "m").exec(osRelease)?.[1]?.split(" ") ?? [];
  const systems = [...words("ID"), ...words("ID_LIKE")];
  if (systems.includes("debian") || systems.includes("ubuntu"))
    return "sudo apt install -y openssh-server && sudo systemctl enable --now ssh";
  if (systems.includes("fedora"))
    return "sudo dnf install -y openssh-server && sudo systemctl enable --now sshd";
  return undefined;
}

export function noSsh(name: string, port: number | undefined, osRelease?: string): Refusal {
  if (port !== undefined && port !== 22)
    return { reason: "no-ssh", message: `No SSH server answers on port ${port} of ${name}.` };
  const command = sshCommand(osRelease ?? readable("/etc/os-release"));
  return {
    reason: "no-ssh",
    message: command
      ? `No SSH server is running on ${name}, and the phone connects over SSH. Run this command there, then try again.`
      : `No SSH server is running on ${name}, and the phone connects over SSH. Install and start OpenSSH there, then try again.`,
    ...(command ? { command } : {}),
  };
}

/** The `AuthorizedKeysFile` of the SSH server's settings, where this user may read them. */
export function keyFiles(folder = "/etc/ssh"): string[] | undefined {
  const included = join(folder, "sshd_config.d");
  let names: string[] = [];
  try {
    names = readdirSync(included).filter((name) => name.endsWith(".conf"));
  } catch {
    names = [];
  }
  const files = [...names.sort().map((name) => join(included, name)), join(folder, "sshd_config")];
  for (const file of files) {
    const general = readable(file).split(/^\s*Match\s/im, 1)[0]!;
    const match = /^\s*AuthorizedKeysFile[\s=]+(.+?)\s*$/im.exec(general);
    if (match) return match[1]!.split(/\s+/).map((path) => path.replace(/^"|"$/g, ""));
  }
  return undefined;
}

function readsOurFile(paths: readonly string[], home: string, user: string) {
  return paths.some((path) => {
    const full = path.replaceAll("%h", home).replaceAll("%u", user);
    return join(full.startsWith("/") ? "/" : home, full) === join(home, ".ssh/authorized_keys");
  });
}

export function keyRefused(name: string, user: string, home: string, paths = keyFiles()): Refusal {
  const reason = "key-refused";
  if (paths && !readsOurFile(paths, home, user))
    return {
      reason,
      message: `The SSH server on ${name} is set to read keys from ${paths.join(" ")}, not from ~/.ssh/authorized_keys, so Whaleshark cannot let a phone in.`,
    };
  if (statSync(home).mode & 0o022)
    return {
      reason,
      message: `Other users can write to ${home} on ${name}, so its SSH server ignores the keys in it. Run this command there, then try again.`,
      command: "chmod go-w ~",
    };
  return {
    reason,
    message: `The SSH server on ${name} did not take the key that Whaleshark added for ${user}. It may read keys from another place, or not let ${user} in.`,
  };
}

export const keysOff = (name: string): Refusal => ({
  reason: "keys-off",
  message: `The SSH server on ${name} does not take keys. Set PubkeyAuthentication to yes in /etc/ssh/sshd_config there and restart it, then try again.`,
});

export const blockedNow = (name: string): Refusal => ({
  reason: "blocked",
  message: `The SSH server on ${name} takes no new connections from this computer for a moment. Wait a minute, then try again.`,
});

export const noDoor = (name: string): Refusal => ({
  reason: "no-door",
  message: `The SSH server that Whaleshark set up for phones in the Linux of ${name} does not answer. Close this and try again, so that Whaleshark sets it up anew.`,
});

export const doorRefused = (name: string): Refusal => ({
  reason: "key-refused",
  message: `The SSH server that Whaleshark set up for phones in the Linux of ${name} did not take the key that Whaleshark added. Other users may be able to write to your home folder there, or the server runs as another user.`,
});
