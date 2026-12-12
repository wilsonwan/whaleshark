import { execFileSync } from "node:child_process";
import { useWindowlessSubsystem } from "./windows-helper.ts";

if (process.platform === "win32") {
  execFileSync(process.execPath, ["--build-sea", "askpass.json"], { stdio: "inherit" });
  useWindowlessSubsystem("dist/whaleshark-askpass.exe");
}
