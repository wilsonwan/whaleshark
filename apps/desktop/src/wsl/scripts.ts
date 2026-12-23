import { logsFolderName } from "@whaleshark/server-release";

/** Every script here is constant: a value from the person's computer reaches it on standard input. */

const program = `case "$XDG_DATA_HOME" in
  /*) base=$XDG_DATA_HOME ;;
  *) base=$HOME/.local/share ;;
esac
d=$base/whaleshark/server/current
if [ -z "$XDG_RUNTIME_DIR" ] && [ -d "/run/user/$(id -u)" ]; then
  export XDG_RUNTIME_DIR=/run/user/$(id -u)
fi
`;

/**
 * Windows starts Linux for this command, so the service may still be starting. `is-system-running`
 * then waits for the person's services, and `--wait` for the server's socket.
 */
export const attachScript =
  program +
  `if [ ! -d /run/systemd/system ]; then
  echo 'WHALESHARK-ATTACH 1 no-systemd'
elif [ ! -x "$d/node" ]; then
  echo 'WHALESHARK-ATTACH 1 not-installed'
else
  timeout 12 systemctl --user is-system-running --wait >/dev/null 2>&1
  if systemctl --user is-active --quiet whaleshark-server.service; then
    exec "$d/node" "$d/lib/main.js" attach --wait
  fi
  exec "$d/node" "$d/lib/main.js" attach
fi`;

export const holdScript = program + `exec "$d/node" "$d/lib/main.js" hold`;

export const noSystemd = 21;

/** Runs as root. Keeps every other line of the file, and a copy of the file as it was. */
export const enableSystemdScript = `umask 022
[ -x /usr/lib/systemd/systemd ] || [ -x /lib/systemd/systemd ] || exit ${noSystemd}
file=/etc/wsl.conf
if [ -L "$file" ]; then echo "$file is a link" >&2; exit 4; fi
new=$(mktemp /etc/wsl.conf.XXXXXX) || exit 4
if [ -f "$file" ]; then
  cp -p "$file" "$file.before-whaleshark" || exit 4
  awk '
    /^[ \\t]*\\[/ {
      boot = tolower($0) ~ /^[ \\t]*\\[boot\\]/
      print
      if (boot && !done) { print "systemd=true"; done = 1 }
      next
    }
    boot && tolower($0) ~ /^[ \\t]*systemd[ \\t]*=/ { next }
    { print }
    END { if (!done) print "\\n[boot]\\nsystemd=true" }
  ' "$file" > "$new" || exit 4
else
  printf '[boot]\\nsystemd=true\\n' > "$new" || exit 4
fi
chmod 644 "$new" && mv -f "$new" "$file"`;

/**
 * Runs as root in a Linux that nobody opened yet, with the wanted name on standard input. The user
 * has no password. Any program of that user can become root through `wsl.exe` without one, so
 * `sudo` asks for none either.
 */
export const makeUserScript = `set -e
umask 022
IFS= read -r wanted
name=$(awk -F: '$3 == 1000 { print $1 }' /etc/passwd)
if [ -z "$name" ]; then
  name=$wanted
  while grep -q "^$name:" /etc/passwd /etc/group; do name=\${name}1; done
  useradd --create-home --shell /bin/bash --uid 1000 "$name"
fi
for group in adm sudo users; do
  if grep -q "^$group:" /etc/group; then usermod --append --groups "$group" "$name"; fi
done
rules=$(mktemp)
printf '%s ALL=(ALL) NOPASSWD:ALL\\n' "$name" > "$rules"
visudo -cqf "$rules"
install -m 440 "$rules" /etc/sudoers.d/90-whaleshark
rm -f "$rules"
printf 'WHALESHARK-USER %s\\n' "$name"`;

export const systemdRunsScript = "[ -d /run/systemd/system ]";
export const userIdScript = "id -u";
/** Runs as root. */
export const keepUserScript = (uid: number) => `loginctl enable-linger ${uid}`;

/** Runs as root. `packages` are names this app knows. */
const installers = {
  apt: "export DEBIAN_FRONTEND=noninteractive\napt-get update && apt-get install -y --no-install-recommends",
  dnf: "dnf install -y",
  zypper: "zypper --non-interactive install",
  pacman: "pacman -Sy --noconfirm --needed",
};
export const toolsScript = (manager: keyof typeof installers, packages: readonly string[]) =>
  `${installers[manager]} ${packages.join(" ")}`;

/** Reads a Windows path on standard input. The mark tells the answer from what a login prints. */
export const folderScript = `IFS= read -r path
folder=$(wslpath -u "$path") || exit 1
[ -d "$folder" ] || exit 1
printf 'WHALESHARK-FOLDER %s\\n' "$folder"`;

/** Prints where Windows finds the server's logs. */
export const logsScript = `folder=$HOME/.whaleshark/${logsFolderName}
mkdir -p "$folder" || exit 1
printf 'WHALESHARK-FOLDER %s\\n' "$(wslpath -w "$folder")"`;
