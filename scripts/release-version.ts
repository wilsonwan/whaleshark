import { readBounded } from "./android-bounded-read.ts";

export function appVersion(path = "apps/android/version.txt") {
  const version = readBounded(path, 64).toString().trim();
  if (!/^\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(version)) throw new Error("Invalid Android app version.");
  return version;
}

export function checkVersion(version: string, app = appVersion()) {
  if (version !== app) {
    const label = version.slice(0, 64).replace(/[^a-zA-Z0-9.+-]/g, "?");
    throw new Error(`The release is ${label}, but the app is ${app}.`);
  }
}
