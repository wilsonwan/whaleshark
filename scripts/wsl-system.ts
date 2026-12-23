import { execFileSync, spawnSync } from "node:child_process";
import { join } from "node:path";
import { wslServers } from "./wsl-servers.ts";

/** The system that the app itself sets up. */
export const wslSystem = "Ubuntu-24.04";
const releaseHost = "github.com";

/**
 * Changes the system to what another person's may be: systemd off and no program that downloads. The release's address then leads to a server in the system itself, so the download is
 * the real one but for where the file comes from. Everything else in the check is real.
 */
export const prepareScript = `set -eu
export DEBIAN_FRONTEND=noninteractive
servers=$(wslpath -u "$1")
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
printf '[network]\\ngenerateHosts=false\\n\\n[boot]\\nsystemd=false\\n' > /etc/wsl.conf
`;

function wsl(args: string[], input?: string) {
  execFileSync("wsl.exe", args, {
    stdio: [input === undefined ? "ignore" : "pipe", "inherit", "inherit"],
    input,
    env: { ...process.env, WSL_UTF8: "1" },
  });
}

/** The first call can fail while Windows still works on WSL. */
export function removeWsl(): void {
  const uninstall = () => spawnSync("wsl.exe", ["--uninstall"], { stdio: "inherit" }).status === 0;
  if (!uninstall() && !uninstall()) throw new Error("WSL could not be removed.");
}

export function prepareWslSystem(): void {
  wsl(
    ["-d", wslSystem, "--user", "root", "--cd", "/", "--exec", "/bin/sh", "-s", "--", wslServers],
    prepareScript,
  );
  wsl(["--terminate", wslSystem]);
}

export function removeWslSystem(): void {
  wsl(["--unregister", wslSystem]);
}

const tests = join("apps", "desktop", "src", "wsl");
export const wslSetupTest = join(tests, "real-setup.test.ts");
export const wslTest = join(tests, "real.test.ts");
export const wslPhonesTest = join("scripts", "wsl-phones.test.ts");
