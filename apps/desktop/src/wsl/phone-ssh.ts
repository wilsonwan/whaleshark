import { phoneSshPort } from "@whaleshark/protocol";
import { noSystemd } from "./scripts";

/** Every script here is constant: a value from the person's computer reaches it on standard input. */

export const phoneSshFolder = "/etc/whaleshark-phones";
export const noSuchUser = 22;
export const portTaken = 23;

const unit = "whaleshark-phones";
const key = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAI[A-Za-z0-9+/]{43}";
const phone = `restrict,command="sh -c 'WHALESHARK_PHONE=([0-9a-f]{32}); .*" ${key} whaleshark-phone-\\1`;
const once = `restrict,expiry-time="[0-9]{14}Z?",command="[^"]*" ${key} whaleshark-pair-[0-9a-f]{12}-[0-9a-f]{32}`;

/**
 * Prints the keys that Whaleshark itself wrote to a person's `authorized_keys`, and no other.
 * OpenSSH checks who can write to that file only when it reads it itself, so this does it here.
 */
export const phoneKeysScript = `#!/bin/sh
file=$1/.ssh/authorized_keys
[ -f "$file" ] || exit 0
[ -z "$(find -L "$1" "$1/.ssh" "$file" -maxdepth 0 \\( -perm -020 -o -perm -002 \\))" ] || exit 0
[ -O "$file" ] || exit 0
exec grep -Ex -e '${phone.replaceAll("'", `'\\''`)}' -e '${once}' "$file"
`;

const settings = `AddressFamily inet
AllowUsers $user
AuthenticationMethods publickey
AuthorizedKeysCommand ${phoneSshFolder}/keys %h
AuthorizedKeysCommandUser $user
AuthorizedKeysFile none
ClientAliveCountMax 4
ClientAliveInterval 30
DisableForwarding yes
HostKey ${phoneSshFolder}/host_key
KbdInteractiveAuthentication no
LoginGraceTime 30
PasswordAuthentication no
PermitRootLogin no
PermitTTY no
PermitTunnel no
PermitUserEnvironment no
PermitUserRC no
PidFile none
PrintMotd no
PubkeyAuthentication yes
UsePAM yes`;

/** `systemd` stops a socket for good after 200 connections in two seconds, so that is off. */
const socketUnit = `[Unit]
Description=SSH for the phones that Whaleshark let in

[Socket]
ListenStream=127.0.0.1:${phoneSshPort}
Accept=yes
MaxConnections=32
TriggerLimitIntervalSec=0

[Install]
WantedBy=sockets.target`;

/** The system's own SSH server also needs \`/run/sshd\`, so the folder stays. */
const serviceUnit = `[Unit]
Description=SSH for a phone that Whaleshark let in

[Service]
ExecStart=-$sshd -i -f ${phoneSshFolder}/sshd_config
StandardInput=socket
StandardError=journal
RuntimeDirectory=sshd
RuntimeDirectoryMode=0755
RuntimeDirectoryPreserve=yes`;

/**
 * Runs as root, with the person's user name on standard input. It can run again at any time: it
 * keeps the host key, and the connections that are open. An SSH server that the system has stays
 * as it is; one that this installs is off, because only its program is needed.
 */
export const installPhoneSshScript = `set -e
umask 022
IFS= read -r user
case "$user" in ''|root|[!a-z_]*|*[!a-z0-9_.-]*) exit ${noSuchUser} ;; esac
id -u "$user" >/dev/null 2>&1 || exit ${noSuchUser}
[ -d /run/systemd/system ] || exit ${noSystemd}
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
had=$(command -v sshd || true)
if [ -z "$had" ] || ! command -v ssh-keyscan >/dev/null; then
  if command -v apt-get >/dev/null; then
    export DEBIAN_FRONTEND=noninteractive
    policy=/usr/sbin/policy-rc.d
    if [ ! -e "$policy" ] && [ ! -L "$policy" ]; then
      trap 'rm -f /usr/sbin/policy-rc.d' EXIT
      printf '#!/bin/sh\\nexit 101\\n' > "$policy"
      chmod 755 "$policy"
    fi
    apt-get update
    apt-get -o DPkg::Lock::Timeout=120 install -y --no-install-recommends openssh-server openssh-client
  elif command -v dnf >/dev/null; then
    dnf install -y openssh-server openssh-clients
  elif command -v zypper >/dev/null; then
    zypper --non-interactive install openssh-server openssh-clients
  elif command -v pacman >/dev/null; then
    pacman -Sy --noconfirm --needed openssh
  fi
  if [ -z "$had" ]; then
    for own in ssh.socket ssh.service sshd.socket sshd.service; do
      systemctl disable --now "$own" >/dev/null 2>&1 || true
    done
  fi
fi
sshd=$(command -v sshd)
install -d -m 755 ${phoneSshFolder}
[ -s ${phoneSshFolder}/host_key ] || ssh-keygen -q -t ed25519 -N '' -C whaleshark -f ${phoneSshFolder}/host_key </dev/null
cat > ${phoneSshFolder}/keys.new <<'KEYS'
${phoneKeysScript}KEYS
chmod 755 ${phoneSshFolder}/keys.new
mv -f ${phoneSshFolder}/keys.new ${phoneSshFolder}/keys
cat > ${phoneSshFolder}/sshd_config.new <<SETTINGS
${settings}
SETTINGS
mv -f ${phoneSshFolder}/sshd_config.new ${phoneSshFolder}/sshd_config
cat > /etc/systemd/system/${unit}@.service <<SERVICE
${serviceUnit}
SERVICE
cat > /etc/systemd/system/${unit}.socket <<'SOCKET'
${socketUnit}
SOCKET
systemctl daemon-reload
systemctl enable ${unit}.socket
systemctl reset-failed ${unit}.socket 2>/dev/null || true
systemctl start ${unit}.socket || exit ${portTaken}
install -d -m 755 /run/sshd
"$sshd" -t -f ${phoneSshFolder}/sshd_config`;

/** Runs as root. The program of the SSH server stays: something else may use it by now. */
export const removePhoneSshScript = `systemctl disable --now ${unit}.socket 2>/dev/null
systemctl stop '${unit}@*.service' 2>/dev/null
rm -f /etc/systemd/system/${unit}.socket /etc/systemd/system/${unit}@.service
rm -rf ${phoneSshFolder}
systemctl daemon-reload`;

/** The mark tells the name from what a login prints. */
export const userNameScript = `printf 'WHALESHARK-USER %s\\n' "$(id -un)"`;
