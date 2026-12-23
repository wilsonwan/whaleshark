import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { wslServers } from "./wsl-servers.ts";

/** A name with what a command line could trip over. No person has a system of this name. */
export const wslSystem = "Whaleshark-check.1";
const image = "Ubuntu-24.04";
const releaseHost = "github.com";

/**
 * Makes the system as a person's may be: with a user of its own, systemd off and no program that
 * downloads. The release's address then leads to a server in the system itself, so the download is
 * the real one but for where the file comes from. Everything else in the check is real.
 */
export const prepareScript = `set -eu
export DEBIAN_FRONTEND=noninteractive
servers=$(wslpath -u "$1")
useradd --create-home --shell /bin/bash person
install -d /srv/release
cp "$servers"/*.tar.gz /srv/release/
cd /srv
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -subj '/CN=${releaseHost}' \\
  -addext 'subjectAltName=DNS:${releaseHost}' -keyout release.key -out release.crt 2>/dev/null
cp release.crt /usr/local/share/ca-certificates/whaleshark-check.crt
update-ca-certificates >/dev/null
cat > /srv/serve.py <<'PY'
import http.server, os, ssl
class Handler(http.server.SimpleHTTPRequestHandler):
    def translate_path(self, path):
        return os.path.join("/srv/release", os.path.basename(path))
server = http.server.ThreadingHTTPServer(("127.0.0.1", 443), Handler)
context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
context.load_cert_chain("/srv/release.crt", "/srv/release.key")
server.socket = context.wrap_socket(server.socket, server_side=True)
server.serve_forever()
PY
cat > /etc/systemd/system/release.service <<'UNIT'
[Service]
ExecStart=/usr/bin/python3 /srv/serve.py
[Install]
WantedBy=multi-user.target
UNIT
ln -s /etc/systemd/system/release.service /etc/systemd/system/multi-user.target.wants/
echo '127.0.0.1 ${releaseHost}' >> /etc/hosts
apt-get remove -y curl wget >/dev/null
printf '[network]\\ngenerateHosts=false\\n\\n[boot]\\nsystemd=false\\n\\n[user]\\ndefault=person\\n' > /etc/wsl.conf
`;

function wsl(args: string[], input?: string) {
  execFileSync("wsl.exe", args, {
    stdio: [input === undefined ? "ignore" : "pipe", "inherit", "inherit"],
    input,
    env: { ...process.env, WSL_UTF8: "1" },
  });
}

export function makeWslSystem(): void {
  wsl(["--install", image, "--name", wslSystem, "--no-launch"]);
  wsl(
    ["-d", wslSystem, "--user", "root", "--cd", "/", "--exec", "/bin/sh", "-s", "--", wslServers],
    prepareScript,
  );
  wsl(["--manage", wslSystem, "--set-default-user", "person"]);
  wsl(["--terminate", wslSystem]);
}

export function removeWslSystem(): void {
  wsl(["--unregister", wslSystem]);
}

export const wslTest = join("apps", "desktop", "src", "wsl", "real.test.ts");
