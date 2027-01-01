import { lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { createServer, type Socket } from "node:net";
import { join } from "node:path";
import { terminalIdSchema, terminalPageUrlSchema } from "@whaleshark/protocol";
import { programs } from "../program.ts";
import { terminalLaunchVariable, terminalVariable } from "./host-protocol.ts";

const quote = (text: string) => "'" + text.replaceAll("'", "'\\''") + "'";

function opener(folder: string, socket: string) {
  const send = `
const net = require("node:net");
const url = process.argv[1];
const env = process.env;
const client = net.createConnection(${JSON.stringify(socket)});
client.on("error", () => {});
client.setTimeout(750, () => client.destroy());
client.once("connect", () => client.end(JSON.stringify([
  env.${terminalVariable}, env.${terminalLaunchVariable}, url
])));
`;
  return `#!/bin/sh
if [ -z "$BROWSER" ] || [ "$BROWSER" = whaleshark-open ]; then
  case "$1" in
    [Hh][Tt][Tt][Pp]://*|[Hh][Tt][Tt][Pp][Ss]://*)
      case "$1" in *[[:cntrl:]]*) exit 1 ;; esac
      printf '%s\\n' "$1"
      exec ${quote(process.execPath)} -e ${quote(send)} -- "$1"
      ;;
  esac
fi
PATH=\${PATH#${quote(folder)}:}
export PATH
if [ "$BROWSER" = whaleshark-open ]; then unset BROWSER; fi
original=$WHALESHARK_XDG_OPEN
unset WHALESHARK_XDG_OPEN
[ -n "$original" ] || exit 127
exec "$original" "$@"
`;
}

export function pageOpener(dataDir: string, open: (id: string, mark: string, url: string) => void) {
  const folder = join(dataDir, "opener");
  const path = join(folder, "page");
  const clients = new Set<Socket>();
  const listener = createServer((client) => {
    clients.add(client);
    client.once("close", () => clients.delete(client));
    client.on("error", () => client.destroy());
    client.setTimeout(1000, () => client.destroy());
    let text = "";
    client.setEncoding("utf8");
    client.on("data", (chunk: string) => {
      text += chunk;
      if (text.length > 16384) client.destroy();
    });
    client.once("end", () => {
      let message: unknown;
      try {
        message = JSON.parse(text);
      } catch {
        return;
      }
      if (!Array.isArray(message) || message.length !== 3) return;
      const id = terminalIdSchema.safeParse(message[0]);
      const mark: unknown = message[1];
      const url = terminalPageUrlSchema.safeParse(message[2]);
      if (id.success && typeof mark === "string" && url.success) open(id.data, mark, url.data);
    });
  });
  listener.on("error", () => listener.close());
  listener.maxConnections = 32;
  try {
    mkdirSync(folder, { mode: 0o700, recursive: true });
    const dir = lstatSync(folder);
    if (!dir.isDirectory() || dir.uid !== process.getuid?.() || dir.mode & 0o077) return;
    const script = opener(folder, path);
    for (const name of ["xdg-open", "whaleshark-open"]) {
      const file = join(folder, name);
      const temp = file + ".new-" + process.pid;
      writeFileSync(temp, script, { mode: 0o700, flag: "wx" });
      renameSync(temp, file);
    }
    if (lstatSync(path, { throwIfNoEntry: false })?.isSocket()) unlinkSync(path);
    listener.listen(path);
  } catch {
    return;
  }
  return {
    install(env: Record<string, string>) {
      if (env.BROWSER !== undefined) return;
      env.PATH ??= "/usr/bin:/bin";
      env.WHALESHARK_XDG_OPEN = programs.find("xdg-open", env, "terminal") ?? "";
      env.PATH = folder + ":" + env.PATH;
      env.BROWSER = "whaleshark-open";
    },
    close() {
      for (const client of clients) client.destroy();
      listener.close();
    },
  };
}
