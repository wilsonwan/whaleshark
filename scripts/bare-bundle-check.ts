import { execFile, spawnSync } from "node:child_process";
import { promisify } from "node:util";

const run = promisify(execFile);
const checkTimeoutMs = 4 * 60_000;

/** Systems on which people install the server, as they are before anything is added. */
export const bareImages = [
  "docker.io/library/ubuntu:24.04",
  "docker.io/library/ubuntu:26.04",
  "docker.io/library/debian:13",
];

/**
 * Runs in the bundle's folder. It loads the native packages, starts the server and waits until it
 * answers. A library path among the variables of a program that Node starts is a failure.
 */
export const bareScript = `set -eu
export HOME=/tmp/home
mkdir -p "$HOME"
if ldconfig -p | grep -q 'libatomic\\.so\\.1'; then
  echo 'The system has its own libatomic, so this check proves nothing' >&2
  exit 1
fi
./node -e '
  const { execFileSync } = require("node:child_process");
  const names = execFileSync("env", { encoding: "utf8" }).match(/^LD_[A-Z_]+/gm);
  if (names) throw new Error("Programs that Node starts get " + names.join(", "));
'
for name in node-pty koffi transcribe-cpp; do
  ./node --input-type=module -e "await import('$name')"
done
./node --disable-sigusr1 lib/main.js run --data-dir /tmp/data 2>/tmp/log &
tries=0
until ./node --disable-sigusr1 lib/main.js status --data-dir /tmp/data 2>&1 | grep -q 'Server answers: yes'; do
  tries=$((tries + 1))
  if [ "$tries" -ge 60 ]; then
    cat /tmp/log >&2
    exit 1
  fi
  sleep 0.5
done
echo 'The server answers'`;

export function containerArguments(bundle: string, image: string): string[] {
  return [
    "run",
    "--rm",
    "--network=none",
    "--security-opt=label=disable",
    `--volume=${bundle}:/server:ro`,
    "--workdir=/server",
    image,
    "sh",
    "-c",
    bareScript,
  ];
}

export function containerProgram(
  works: (name: string) => boolean = (name) => spawnSync(name, ["--version"]).status === 0,
): string {
  const found = ["docker", "podman"].find(works);
  if (found === undefined) throw new Error("This check needs Docker or Podman");
  return found;
}

/** Starts the bundle's server in each bare system. Throws at the first in which it does not answer. */
export async function checkBareBundle(
  bundle: string,
  log: (line: string) => void,
  program = containerProgram(),
): Promise<void> {
  for (const image of bareImages) {
    try {
      await run(program, ["pull", "--quiet", image], { timeout: checkTimeoutMs });
      await run(program, containerArguments(bundle, image), { timeout: checkTimeoutMs });
    } catch (error) {
      const { stderr, message } = error as Error & { stderr?: string };
      throw new Error(`The server does not start in ${image}: ${stderr?.trim() || message}`, {
        cause: error,
      });
    }
    log(`ok: the server starts and answers in ${image}`);
  }
}
