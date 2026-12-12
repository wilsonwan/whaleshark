import { execFileSync } from "node:child_process";

if (process.platform === "win32") {
  execFileSync(process.execPath, ["--build-sea", "askpass.json"], { stdio: "inherit" });
}
