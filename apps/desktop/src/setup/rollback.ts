import { compare, version } from "./probe";
import { SetupError, type Result } from "./run";
import { plainText } from "../ssh/text";

export interface Preview {
  from: string;
  to: string;
  restoresBackupFrom: string | null;
}
const reasons: Record<number, string> = {
  1: "The service or rollback failed. The server may have changed.",
  2: "Rollback needs an installed server bundle.",
  3: "The data folder is locked.",
  4: "There is no usable earlier server with the required database information.",
  10: "No matching backup is kept, so the older server cannot open the database.",
};

function time(value: unknown): value is string | null {
  if (value === null) return true;
  if (typeof value !== "string" || !/^\d{8}T\d{6}Z$/.test(value)) return false;
  const iso = value.replace(/^(....)(..)(..T)(..)(..)(..Z)$/, "$1-$2-$3$4:$5:$6");
  return (
    Number.isFinite(Date.parse(iso)) && new Date(iso).toISOString().replace(".000", "") === iso
  );
}

export function rollbackResult(
  { code, output }: Result,
  preview: boolean,
): { preview?: Preview; message?: string } {
  const line = output.stderr.toString().trimEnd().split("\n").at(-1) ?? "";
  const diagnostic = plainText(Buffer.from(line).subarray(-512).toString());
  const error = code
    ? `Rollback failed (exit ${code}). ${reasons[code] ?? "Check the installed version."} ${diagnostic}`.trimEnd()
    : "";
  const bad = new SetupError(
    error || "Could not read the rollback result. Check the installed version.",
  );
  if (output.truncated || (preview && code)) throw bad;
  let data: unknown;
  try {
    data = JSON.parse(output.stdout.toString());
  } catch {
    throw bad;
  }
  if (!data || typeof data !== "object") throw bad;
  const { from, to, restoresBackupFrom, restoredBackup, keptDatabase } = data as Record<
    string,
    unknown
  >;
  if (!version(from) || !version(to) || compare(from, to) <= 0) throw bad;
  if (preview) {
    if (!time(restoresBackupFrom)) throw bad;
    return { preview: { from, to, restoresBackupFrom } };
  }
  const prefix = "server.db.rolled-back-";
  if (
    !time(restoredBackup) ||
    (keptDatabase !== null &&
      (typeof keptDatabase !== "string" ||
        !keptDatabase.startsWith(prefix) ||
        !time(keptDatabase.slice(prefix.length))))
  )
    throw bad;
  const message = [
    `Rolled back from ${from} to ${to}.`,
    restoredBackup ? `Restored the backup from ${restoredBackup}.` : "No backup was restored.",
    keptDatabase && `Kept the newer database as ${keptDatabase}.`,
  ]
    .filter(Boolean)
    .join(" ");
  if (error) throw new SetupError(error + " " + message);
  return { message };
}
