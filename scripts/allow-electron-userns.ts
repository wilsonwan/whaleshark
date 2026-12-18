import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import { electronProfile } from "./electron-profile.ts";

const binary = process.argv[2];
if (process.env.GITHUB_ACTIONS !== "true" || !binary)
  throw new Error("Expected an Electron binary in CI");
const path =
  binary === "apps/desktop/node_modules/electron/dist/electron"
    ? join(realpathSync("apps/desktop/node_modules/electron"), "dist/electron")
    : binary;
execFileSync("sudo", ["apparmor_parser", "-r"], { input: electronProfile(path) });
