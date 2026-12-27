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

/** The files that a running or finished update keeps in the program folder. */
const updateFiles = `case "$XDG_CONFIG_HOME" in /*) config=$XDG_CONFIG_HOME ;; *) config=$HOME/.config ;; esac
unit=whaleshark-update.service
unitFile=$config/systemd/user/$unit
link=$program/.update
running() {
  id=
  target=$(readlink "$link" 2>/dev/null) || return 1
  id=\${target#.update-}
  case "$id" in *[!0-9a-f]*|'') return 1 ;; esac
  job=$program/.update-$id
  read -r version by < "$job/job" 2>/dev/null
}
report() {
  if running; then
    state=$(head -n 1 "$job/state" 2>/dev/null) || state=download
    echo "update=$id $by \${state:-download} $version"
  else echo update=none
  fi
  result=$(head -c 500 "$program/.update-result" 2>/dev/null | head -n 1) || result=
  echo "result=\${result:-none}"
}
`;

const publication = `claimPublication() {
  claim=$program/.handover-$1
  ln -sT "$$" "$claim" || changed
  trap 'rm -f -- "$claim"' EXIT
  for other in "$program"/.handover-*; do
    [ "$other" != "$claim" ] || continue
    owner=$(readlink "$other") || continue
    case "$owner" in ''|*[!0-9]*) continue ;; esac
    [ ! -d "/proc/$owner" ] || changed
  done
}
`;

const recoverPublication =
  publication +
  `abandonedInstall() {
  running && [ "$target" = ".update-$id" ] && [ "\${#id}" = 12 ] &&
    [ "$(cat "$job/state" 2>/dev/null)" = install ] || return 1
  status=$(systemctl --user show --property=ActiveState,Job "$unit" 2>/dev/null) || return 1
  [ "$status" = ActiveState=inactive ] || [ "$status" = ActiveState=failed ]
}
if abandonedInstall; then (
  changed() { exit 0; }
  claimPublication "probe-$$"
  before=$id
  abandonedInstall && [ "$id" = "$before" ] || exit 0
  echo "failed $version The update stopped during installation." > "$claim.result" &&
    mv -fT "$claim.result" "$program/.update-result" && rm -f -- "$link"
); fi
needsRecovery() {
  enabled=
  running && [ "$target" = ".update-$id" ] && [ "\${#id}" = 12 ] &&
    [ "$(cat "$job/state" 2>/dev/null)" = download ] || return 1
  [ ! -e "$job/starts" ] && [ "$(readlink "$job/verdict")" != install ] || return 1
  [ -e "$unitFile" ] || return 0
  [ -r "$unitFile" ] || return 1
  grep -Fq "/.update-$id/run.sh" "$unitFile"
  case "$?" in 1) return 0 ;; 0) ;; *) return 1 ;; esac
  enabled=$(systemctl --user is-enabled "$unit" 2>/dev/null)
  case "$enabled" in enabled|disabled) ;; *) return 1 ;; esac
  status=$(systemctl --user show --property=ActiveState,Job "$unit" 2>/dev/null) || return 1
  [ "$status" = ActiveState=inactive ]
}
if needsRecovery; then (
  changed() { exit 0; }
  claimPublication "probe-$$"
  needsRecovery || exit 0
  rm -f -- "$program/.handover-$id"
  if [ "$enabled" = enabled ]; then
    if systemctl --user daemon-reload >/dev/null 2>&1; then
      needsRecovery || exit 0
      [ "$enabled" = enabled ] && [ ! -L "$job/verdict" ] &&
        systemctl --user start "$unit" --no-block >/dev/null 2>&1 && exit 0
    fi
    [ "$enabled" = enabled ] && systemctl --user disable "$unit" >/dev/null 2>&1
  fi
  ln -sT cancel "$job/verdict" 2>/dev/null || [ "$(readlink "$job/verdict")" = cancel ] || exit 0
  echo "failed $version The service manager there did not take the update." > "$job/result" &&
    mv -f "$job/result" "$program/.update-result"
  rm -f -- "$link" && rm -rf -- "$job" "$program/.stage-$id"
); fi
`;

const probe =
  common +
  space +
  updateFiles +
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
if [ -e "$config/systemd/user/whaleshark-server.service" ]; then echo service=yes; else echo service=no; fi
${recoverPublication}report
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
`;

export const probeScript =
  probe +
  `d=$program/current
if [ -L "$d" ] && { [ ! -f "$d/node" ] || [ ! -x "$d/node" ] || [ ! -f "$d/lib/main.js" ] || [ ! -r "$d/lib/main.js" ]; }; then echo incomplete=yes; fi
exit 0`;

export const lingerScript = common + `exec loginctl --no-ask-password enable-linger "$uid"`;
export const rollbackScript = (preview: boolean) =>
  common +
  `cd "$program/current" || exit 4
` +
  (preview
    ? "exec ./node lib/main.js rollback --dry-run --json"
    : `result=$program/.update-result
from=$(readlink "$program/current")
if ! read -r outcome version rest 2>/dev/null < "$result" || [ "$outcome" != cancelled ] ||
   ! printf '%s\\n' "\${from%%+*}" "\${version%%+*}" | sed 's/-/~/' | sort -VCu; then
  exec ./node lib/main.js rollback --json
fi
./node lib/main.js rollback --json
code=$?
if read -r outcome left rest 2>/dev/null < "$result" && [ "$outcome" = undone ] && [ "$left" = "$from" ]; then
  saved=$(mktemp "$result.XXXXXXXX") || exit 1
  printf 'cancelled %s\\n' "$version" > "$saved" && mv -fT "$saved" "$result" || { rm -f "$saved"; exit 1; }
fi
exit "$code"`);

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
if safe "$program" && [ ! -e "$stage" ] && [ ! -L "$stage" ]; then exit ${updateCodes.missingStage}; fi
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

/** Exit codes of the update scripts, which the server never exits with. */
export const updateCodes = {
  /** Another update is there than the one the app knows. */
  changed: 21,
  /** The computer cannot take the update over, so the app has to stay. */
  notTaken: 22,
  /** The install has begun, so it cannot be cancelled. */
  tooLate: 23,
  missingStage: 24,
} as const;

export interface HandOver {
  /** `itself` when no person pressed Update. */
  by: "person" | "itself";
  /** Does not wait until nothing runs there. */
  now: boolean;
  /** The id of the update that this one replaces, as the last probe gave it. */
  replaces?: string;
  /** The folder of the release on that computer, which is copied instead of a download. */
  bundle?: string;
}

const updateRun = `state() { printf '%s' "$1" > "$job/state.new" && mv -f "$job/state.new" "$job/state"; }
giveUp() {
  if [ "$(readlink "$link")" = ".update-$run" ]; then
    printf 'failed %s %s\\n' "$version" "$1" > "$job/result" && mv -f "$job/result" "$program/.update-result"
    systemctl --user disable "$unit" >/dev/null 2>&1
    rm -f -- "$unitFile" "$link"
    systemctl --user daemon-reload
  fi
  rm -rf -- "$stage" "$job"
  exit 0
}
[ "$(readlink "$link")" = ".update-$run" ] || exit 0
starts=$(cat "$job/starts" 2>/dev/null) || starts=0
[ "$starts" -lt 5 ] || giveUp 'The update stopped again and again.'
echo "$((starts+1))" > "$job/starts"
if [ ! -d "$bundle" ]; then
  state download
  tries=0
  until rm -rf -- "$stage"; sh "$job/stage.sh" > "$job/log" 2>&1; do
    if grep -q '^SPACE ' "$job/log"; then giveUp 'There is not enough free space. The server needs 700 MB.'; fi
    if grep -q '^MISSING$' "$job/log"; then giveUp 'This version can no longer be downloaded. Update the app first.'; fi
    tries=$((tries+1))
    if [ "$tries" -ge 3 ] || grep -q 'did not match the checksum' "$job/log"; then
      giveUp "$(grep -v '^STEP ' "$job/log" | tail -n 1 | tr -cd '[:print:]' | head -c 200)"
    fi
    sleep "$((tries*10))"
  done
fi
ln -sfT "$$" "$stage/.active"
(cd "$bundle" && ./node --version >/dev/null 2>&1) || giveUp 'The new server cannot run on this computer.'
cd "$bundle" || exit 1
exec ./node --disable-sigusr1 lib/main.js update "$job"`;

const quoted = (text: string) => `'${text.replaceAll("'", () => `'\\''`)}'`;

const variables = [
  "PATH",
  "XDG_DATA_HOME",
  "XDG_CONFIG_HOME",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "CURL_CA_BUNDLE",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
].join(" ");

/**
 * Leaves the whole update to a user service on the computer: the download, the wait until nothing
 * runs there, the install, and the way back when the new server does not start. It goes on after a
 * restart of that computer. Prints `HANDED` when the service has begun, and else exits with one of
 * `updateCodes`.
 */
export function handOverScript(
  release: ServerRelease,
  arch: BundleArch,
  run: string,
  { by, now, replaces = "none", bundle }: HandOver,
) {
  const { stage: stageScript } = scripts(release, arch, run, undefined, true);
  if (!/^([a-f0-9]{12}|none)$/.test(replaces)) throw new SetupError("Invalid update.");
  const values = stageScript.slice(common.length, stageScript.indexOf(folders));
  const job = "job=$program/.update-$run\n";
  return (
    common +
    values +
    `by='${by === "itself" ? "itself" : "person"}'
now='${now ? "yes" : "no"}'
replaces='${replaces}'
` +
    updateFiles +
    folders +
    handOver(
      quoted(stageScript + "\n"),
      quoted(common + values + updateFiles + folders + job + updateRun + "\n"),
      bundle,
    )
  );
}

const copied = (from: string) => `mkdir "$stage" && ln -sT "$$" "$stage/.active" &&
  cp -R -- ${quoted(from)} "$stage/unpack" && mv -T "$stage/unpack" "$bundle" && rm -- "$stage/.active" || {
  rm -rf -- "$stage"
  fail 'The server could not be copied. The disk may be full.'
}
`;

const handOver = (
  stageScript: string,
  runScript: string,
  bundle?: string,
) => `fail() { echo "$1" >&2; rm -rf -- "$made"; exit ${updateCodes.notTaken}; }
made=
safe "$program" || fail 'The program folder cannot be used.'
job=$program/.update-$run
mkdir "$job" || fail 'The program folder cannot be used.'
made=$job
echo "$version $by" > "$job/job" && printf download > "$job/state" || fail 'The disk is full.'
if [ "$now" = yes ]; then : > "$job/now"; fi
for name in ${variables}; do
  eval "value=\\\${$name-}"
  if [ -n "$value" ]; then
    printf "%s='%s'\\nexport %s\\n" "$name" "$(printf '%s' "$value" | sed "s/'/'\\\\\\\\''/g")" "$name"
  fi
done > "$job/env"
printf '%s' ${stageScript} > "$job/stage.sh" && {
  printf '. "%s"\\n' '$(dirname "$0")/env'
  printf '%s' ${runScript}
} > "$job/run.sh" || fail 'The disk is full.'
case "$job" in *[\\"\\\\]*) fail 'The program folder has a name that systemd cannot use.' ;; esac
${bundle === undefined ? "" : copied(bundle)}path=$(printf '%s' "$job/run.sh" | sed 's/%/%%/g; s/[$]/$$/g')
changed() {
  rm -rf -- "$made"${bundle === undefined ? "" : ' "$stage"'}
  echo CHANGED
  exit ${updateCodes.changed}
}
${publication}claimPublication "$run"
old=
if running; then
  [ "$id" = "$replaces" ] || changed
  ln -sT cancel "$job/verdict" 2>/dev/null || [ "$(readlink "$job/verdict")" = cancel ] || changed
  old=$job
elif [ "$replaces" != none ]; then changed
fi
job=$made
begin() {
  ln -sT ".update-$run" "$job/link" && mv -fT "$job/link" "$link" || return 1
  mkdir -p "$config/systemd/user" || return 1
  cat > "$job/unit" <<UNIT && mv -f "$job/unit" "$unitFile" || return 1
[Unit]
Description=Whaleshark server update
StartLimitIntervalSec=0

[Service]
Type=exec
ExecStart=/bin/sh "$path"
Restart=on-failure
RestartSec=5
KillMode=mixed
SyslogIdentifier=whaleshark-update

[Install]
WantedBy=default.target
UNIT
  systemctl --user daemon-reload && systemctl --user enable "$unit" 2>/dev/null && systemctl --user restart "$unit"
}
handed() { [ ! -d "$job" ] || { [ -e "$unitFile" ] && [ "$(readlink "$link")" = ".update-$run" ]; }; }
begin && handed || { sleep 1; begin && handed; } || {
  systemctl --user stop "$unit" 2>/dev/null
  rm -f -- "$unitFile" "$link"
${bundle === undefined ? "" : '  rm -rf -- "$stage"\n'}  fail 'The service manager there did not take the update.'
}
if [ -n "$old" ]; then rm -rf -- "$old" "$program/.stage-\${old##*/.update-}"; fi
echo HANDED`;

const known = (id: string, before = "") => {
  if (!/^[a-f0-9]{12}$/.test(id)) throw new SetupError("Invalid update.");
  return `${common}${updateFiles}${before}running && [ "$id" = '${id}' ] || { echo CHANGED; exit ${updateCodes.changed}; }
`;
};

/** Cancels the update `id`, or exits with `tooLate` when its install has begun. */
export const cancelUpdateScript = (id: string) =>
  known(
    id,
    `changed() { echo CHANGED; exit ${updateCodes.changed}; }
${publication}claimPublication "cancel-$$"
`,
  ) +
  `ln -sT cancel "$job/verdict" 2>/dev/null
[ "$(readlink "$job/verdict")" = cancel ] || exit ${updateCodes.tooLate}
systemctl --user stop "$unit" 2>/dev/null
echo "cancelled $version" > "$program/.update-result"
if [ "$(readlink "$link")" = ".update-$id" ]; then
  systemctl --user disable "$unit" 2>/dev/null
  rm -f -- "$unitFile" "$link"
  systemctl --user daemon-reload
fi
rm -rf -- "$job" "$program/.stage-$id"
echo CANCELLED`;

/** Lets the update `id` go on without waiting until nothing runs there. */
export const hurryUpdateScript = (id: string) => known(id) + `: > "$job/now" && echo HURRIED`;
