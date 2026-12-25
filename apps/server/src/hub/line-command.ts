import { hubTakeLine } from "./program.ts";

/** A process group of its own, which the limit of the hub counts. macOS has no `setsid`. */
const inOwnGroup =
  "g=; if command -v setsid; then g=setsid; elif command -v perl; then " +
  'g="perl -MPOSIX=setsid -e setsid;exec(@ARGV)"; fi >/dev/null; ';

/**
 * Runs what the `authorized_keys` of the hub, or of a linked computer, holds for a key, as OpenSSH does for its owner. Tailscale
 * SSH does not read that file. It hands this to the login shell of the account, whichever that is,
 * so it is one word in single quotes without a backslash before another one or a quote.
 */
export function lineCommand(encodedKey: string, word: string): string {
  if (!/^[A-Za-z0-9+/]+=*$/.test(encodedKey) || !/^[a-z-]+$/.test(word))
    throw new RangeError("Neither a key nor a word of the hub");
  const line = `^restrict,command=\\"[^\\"]*\\" ssh-ed25519 ${encodedKey} whaleshark-[a-z]*-[0-9a-f-]*$`;
  return (
    `sh -c 'l=$(grep -s "${line}" "$HOME/.ssh/authorized_keys" | head -n 1); ` +
    `c=\${l#*\\"}; c=\${c%%\\"*}; ` +
    `if [ -z "$c" ]; then echo ${hubTakeLine("gone").trim()}; exit 1; fi; ` +
    `SSH_ORIGINAL_COMMAND=${word}; export SSH_ORIGINAL_COMMAND; ` +
    `${inOwnGroup}$g sh -c "$c"; exit $?'`
  );
}
