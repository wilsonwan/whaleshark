import {
  parseServerRelease,
  serverReleaseUrl,
  type ServerRelease,
  type BundleArch,
} from "./release.ts";

export const prefix = "printf 'WHALESHARK-SETUP\\n'\nprintf 'WHALESHARK-SETUP\\n' >&2\n";

export class SetupError extends Error {}

const common = `umask 077
export LC_ALL=C
case "$XDG_DATA_HOME" in
  /*) base=$XDG_DATA_HOME ;;
  *) case "$HOME" in /*) base=$HOME/.local/share ;; *) exit 4 ;; esac ;;
esac
program=$base/whaleshark/server
uid=$(id -u) || exit 4
if [ -z "$XDG_RUNTIME_DIR" ]; then
  runtime=/run/user/$uid
  if [ -d "$runtime" ] && [ "$(stat -Lc %u "$runtime")" = "$uid" ]; then
    export XDG_RUNTIME_DIR=$runtime
  fi
fi
`;

/** What an installation needs, in KiB. */
export const neededFree = 716_800;

const space = `parent=$program
while [ ! -d "$parent" ]; do
  parent=$(dirname "$parent") || exit 4
done
line=$(df -Pk "$parent" | tail -n 1)
set -f
set -- $line
set +f
free=$4
case "$free" in ''|*[!0-9]*) exit 4 ;; esac
`;

export const probeScript =
  common +
  space +
  `printf 'free=%s\\n' "$free"
printf 'os=%s\\n' "$(uname -s)"
printf 'arch=%s\\n' "$(uname -m)"
libc=$(getconf GNU_LIBC_VERSION 2>/dev/null) || {
  case "$(ldd --version 2>&1)" in *musl*) libc=musl ;; *) libc=unknown ;; esac
}
printf 'libc=%s\\n' "$libc"
if systemctl --user show --property=Version >/dev/null 2>&1; then echo systemd=yes; else echo systemd=no; fi
linger=$(loginctl --no-ask-password show-user "$uid" --property=Linger --value 2>/dev/null) || linger=unknown
case "$linger" in yes|no) ;; *) linger=unknown ;; esac
echo "linger=$linger"
fetch=none
for f in curl wget; do
  if command -v "$f" >/dev/null; then fetch=$f; break; fi
done
echo "fetch=$fetch"
packages=none
for f in apt dnf zypper pacman; do
  if command -v "$f" >/dev/null; then packages=$f; break; fi
done
echo "packages=$packages"
printf 'tools='
for tool in sha256sum tar gzip; do
  if command -v "$tool" >/dev/null; then printf '%s ' "$tool"; fi
done
echo
if [ -L "$program" ] || { [ -e "$program" ] && [ ! -d "$program" ]; }; then exit 4; fi
if [ -L "$program/current" ]; then
  target=$(readlink -n "$program/current" && printf .) || exit 4
  target=\${target%.}
  case "$target" in ''|[!0-9]*|*[!0-9A-Za-z.+-]*) exit 4 ;; esac
  printf 'current=%s\\n' "$target"
elif [ -e "$program/current" ] || { [ -d "$program" ] && [ ! -x "$program" ]; }; then exit 4
else echo current=none
fi
case "$XDG_CONFIG_HOME" in /*) config=$XDG_CONFIG_HOME ;; *) config=$HOME/.config ;; esac
if [ -e "$config/systemd/user/whaleshark-server.service" ]; then echo service=yes; else echo service=no; fi
count=0
for dir in "$program"/[0-9]*; do
  [ -d "$dir" ] && [ ! -L "$dir" ] || continue
  version=\${dir##*/}
  case "$version" in *[!0-9A-Za-z.+-]*) continue ;; esac
  [ "\${#version}" -le 64 ] || continue
  printf 'versions=%s\\n' "$version"
  count=$((count+1))
  if [ "$count" -ge 8 ]; then break; fi
done
exit 0`;

export const lingerScript = common + `exec loginctl --no-ask-password enable-linger "$uid"`;
export const rollbackScript = (preview: boolean) =>
  common +
  `cd "$program/current" || exit 4
exec ./node lib/main.js rollback ${preview ? "--dry-run " : ""}--json`;

const folders = `safe() {
  [ -d "$1" ] && [ ! -L "$1" ] && [ "$(stat -c %u "$1")" = "$uid" ] || return 1
  mode=$(stat -c %a "$1") || return 1
  [ "$((0$mode & 022))" = 0 ]
}
clean() {
  now=$(date +%s) || return
  for old in "$program"/.stage-????????????; do
    suffix=\${old##*.stage-}
    case "$suffix" in *[!0-9a-f]*) continue ;; esac
    safe "$old" || continue
    stamp=$(stat -c %Y "$old") || continue
    [ "$((now-stamp))" -gt 3600 ] || continue
    if [ -L "$old/.active" ]; then
      owner=$(readlink "$old/.active") || continue
      case "$owner" in ''|*[!0-9]*) continue ;; esac
      [ ! -d "/proc/$owner" ] || continue
      rm -f -- "$old/.active" || continue
    fi
    ln -sT "$$" "$old/.active" 2>/dev/null || continue
    rm -rf -- "$old"
  done
}
stage=$program/.stage-$run
case "$url" in
  *-linux-x64.tar.gz) arch=x64 ;;
  *-linux-arm64.tar.gz) arch=arm64 ;;
  *) exit 4 ;;
esac
bundle=$stage/whaleshark-server-$version-linux-$arch
cleanup() {
  echo 'STEP cleanup'
  if safe "$program" && safe "$stage"; then rm -rf -- "$stage"; clean; fi
}
`;

const missingArchive = `http=
  if [ -f "$stage/headers" ]; then
    while read -r protocol value rest; do
      case "$protocol" in HTTP/*) http=\${value%%[!0-9]*} ;; esac
    done < "$stage/headers"
  fi
  if [ "$http" = 404 ]; then echo 'MISSING'; fi
  `;

const stage = (reportMissing: boolean) =>
  `echo 'STEP space'
if [ -e "$program" ] || [ -L "$program" ]; then
  safe "$program" || { echo 'Unsafe program folder' >&2; exit 4; }
  clean
fi
` +
  space +
  `if [ "$free" -lt ${neededFree} ]; then printf 'SPACE %s %s\\n' "$free" "$program"; exit 1; fi
mkdir -p "$program" && safe "$program" && mkdir "$stage" || exit 4
ln -sT "$$" "$stage/.active" || exit 4
trap cleanup EXIT
echo 'STEP download'
if command -v curl >/dev/null; then fetch=curl
elif command -v wget >/dev/null; then fetch=wget
else echo 'Install curl or wget.' >&2; exit 1; fi
redirectError() {
  echo 'The download failed. Only HTTPS redirects are allowed.' >&2
  return 1
}
wgetDownload() {
  next=$url
  redirects=0
  while [ "$redirects" -le 10 ]; do
    rm -f -- "$stage/wget-status" || return 1
    {
      (
        printf '%s\\n' "$next" | wget -q -T 60 -O - --https-only --max-redirect=0 --server-response -i - 2>&1 >&3
        echo "$?" > "$stage/wget-status"
      ) | head -c 8192 > "$stage/headers" || return 1
    } 3>&1
    code=$(cat "$stage/wget-status") || return 1
    [ "$code" = 0 ] && return 0
    next=
    while read -r key value rest; do
      case "$key" in
        [Ll][Oo][Cc][Aa][Tt][Ii][Oo][Nn]:) next=$value ;;
      esac
    done < "$stage/headers"
    case "$next" in
      '') return "$code" ;;
      https://?*) redirects=$((redirects+1)) ;;
      *) redirectError; return 1 ;;
    esac
  done
  return 1
}
(
  if [ "$fetch" = curl ]; then
    curl -fsSL --max-time 600 --proto-redir =https${reportMissing ? ' -D "$stage/headers"' : ""} "$url"
    result=$?
    if [ "$result" = 1 ]; then redirectError; fi
  else
    wgetDownload
    result=$?
  fi
  echo "$result" > "$stage/status"
) | head -c "$((size+1))" > "$stage/archive" || exit 1
status=$(cat "$stage/status") || exit 1
actual=$(stat -c %s "$stage/archive") || exit 1
mismatch() {
  rm -f -- "$stage/archive"
  echo 'The download did not match the checksum this app carries. Nothing was installed.' >&2
  exit 1
}
[ "$actual" -le "$size" ] || mismatch
if [ "$status" != 0 ]; then
  ${reportMissing ? missingArchive : ""}if [ "$fetch" = wget ]; then
    echo "The download failed (wget exit code $status)" >&2
    if [ "$status" = 8 ]; then echo 'The server answered with an error, such as a missing release file' >&2; fi
  fi
  case "$fetch:$status" in
    curl:60|curl:77|wget:5) echo 'This computer could not check that the download is genuine. Its clock may be wrong, or its list of trusted certificates is missing: install the package ca-certificates, then try again.' >&2 ;;
  esac
  exit 1
fi
echo 'STEP verify'
[ "$actual" = "$size" ] || mismatch
sum=$(sha256sum < "$stage/archive") || mismatch
[ "\${sum%% *}" = "$sha" ] || mismatch
echo 'STEP unpack'
unpack=$stage/unpack
mkdir "$unpack" || exit 4
tar --no-same-owner --no-same-permissions -xzf "$stage/archive" -C "$unpack" || exit 4
rm -f -- "$stage/archive" "$stage/status" "$stage/headers" "$stage/wget-status" || exit 4
expected=$unpack/whaleshark-server-$version-linux-$arch
safe "$expected" || exit 4
for item in "$unpack"/* "$unpack"/.[!.]* "$unpack"/..?*; do
  if [ -e "$item" ] || [ -L "$item" ]; then
    [ "$item" = "$expected" ] || { echo 'Unexpected entry beside the server bundle.' >&2; exit 4; }
  fi
done
mv -T "$expected" "$bundle" && rmdir "$unpack" || exit 4
rm -- "$stage/.active" || exit 4
trap - EXIT
printf 'STAGED %s\\n' "$stage"`;

const inactive = `service=$(systemctl --user is-active whaleshark-server.service 2>/dev/null)
case "$?:$service" in
  3:inactive|3:failed|4:inactive|4:unknown) ;;
  *) echo 'The server service may be running. The app cannot tell whether a session is working. Stop the service or connect to its server before installing.' >&2; exit 5 ;;
esac
`;

/** The exit code of the install script when Node does not start. The server never exits with it. */
export const cannotStart = 20;

const install = (checkService: boolean) => `echo 'STEP install'
safe "$program" && safe "$stage" && [ "$(stat -c %a "$stage")" = 700 ] && ln -sT "$$" "$stage/.active" || {
  echo 'The stage is missing or unsafe. Try again.' >&2; exit 4
}
trap cleanup EXIT
${checkService ? inactive : ""}safe "$bundle" && [ ! -L "$bundle/node" ] && [ ! -L "$bundle/lib" ] && [ ! -L "$bundle/lib/main.js" ] || exit 4
(cd "$bundle" && ./node --version >/dev/null) || exit ${cannotStart}
(cd "$bundle" && ./node lib/main.js install)
exit $?`;

/**
 * The scripts that stage and install `release` on a computer. With `reportMissing`, a stage whose
 * download was answered 404 prints the line `MISSING` before it fails.
 */
export function scripts(
  release: ServerRelease,
  arch: BundleArch,
  run: string,
  url = serverReleaseUrl(release.version, arch),
  reportMissing = false,
) {
  const { version, files } = parseServerRelease(JSON.stringify(release));
  if (
    typeof run !== "string" ||
    !/^[a-f0-9]{12}$/.test(run) ||
    (arch !== "x64" && arch !== "arm64") ||
    url !== serverReleaseUrl(version, arch) ||
    url.length > 256
  )
    throw new SetupError("Invalid server release.");
  const { size, sha256 } = files[`linux-${arch}`];
  const values = `url='${url}'
size='${size}'
sha='${sha256}'
version='${version}'
run='${run}'
`;
  const start = common + values + folders;
  return {
    stage: start + stage(reportMissing),
    install: start + install(false),
    installIfStopped: start + install(true),
  };
}
