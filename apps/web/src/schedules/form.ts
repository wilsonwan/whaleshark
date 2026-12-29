import { scheduleMethods, type Schedule, type Params } from "@whaleshark/protocol";
export type Definition = Params<"schedules.create">;
export type Time = Schedule["trigger"]["time"];
export const localZone = () => Intl.DateTimeFormat().resolvedOptions().timeZone;
export function supported(zone: string) {
  try {
    new Intl.DateTimeFormat("en", { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}
export type Field = "name" | "prompt" | "when" | "script" | "target";
export interface Problem {
  field: Field;
  message: string;
}
export function validate(value: Definition, original?: Schedule, now = Date.now(), sample = false) {
  return check(value, original, now, sample)?.message;
}
/** The first problem with `value`, and the field it belongs to. */
export function check(
  value: Definition,
  original?: Schedule,
  now = Date.now(),
  sample = false,
): Problem | undefined {
  const time = value.trigger.time;
  const when = (message: string): Problem => ({ field: "when", message });
  if (time.kind === "once" && original && !original.enabled && value.enabled && time.at <= now)
    return when("This automation’s time has passed. Choose a future time before enabling it.");
  if (
    time.kind === "once" &&
    (!original || !same(value.trigger, original.trigger)) &&
    (time.at < now + 60000 || time.at > now + 366 * 86400000)
  )
    return when("Choose a time 60 seconds to 366 days ahead.");
  if (time.kind === "daily" && !supported(time.zone)) return when("Choose a supported time zone.");
  const parsed = scheduleMethods["schedules.create"].params.safeParse(value);
  if (parsed.success) return;
  const issue = parsed.error.issues.find((i) => !sample || i.path.join(".") !== "target.agent");
  if (!issue) return;
  switch (issue.path[0]) {
    case "name":
      return { field: "name", message: "Name must be 1 to 60 characters without controls." };
    case "script":
      return {
        field: "script",
        message: "Check script must be 1 to 16,384 characters without NUL or unpaired surrogates.",
      };
    case "prompt":
      return {
        field: "prompt",
        message: "Prompt must include non-whitespace and be at most 8,000 characters.",
      };
    case "trigger":
      return when(
        time.kind === "daily"
          ? "Choose 1–7 distinct days and 1–24 distinct HH:MM times at least 15 minutes apart, and a valid zone."
          : time.kind === "every"
            ? "Enter 15 to 10,080 whole minutes."
            : "Choose a date and time.",
      );
    default:
      return {
        field: "target",
        message:
          "Check the target, model and thinking level. Worktree hints allow up to 500 characters.",
      };
  }
}
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (a && b && typeof a === "object" && typeof b === "object") {
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((k) => same(Reflect.get(a, k), Reflect.get(b, k)));
  }
  return false;
}
/** Waiting for the end of the turn is the same whether it is said or not. */
const wayless = (target: Definition["target"]) =>
  target.kind === "self" && target.delivery === "queue"
    ? { kind: target.kind, session: target.session }
    : target;
export function changes(value: Definition, original: Schedule) {
  const patch: Partial<Definition> = {};
  if (!same(wayless(value.target), wayless(original.target))) patch.target = value.target;
  for (const key of ["name", "enabled", "prompt", "trigger"] as const) {
    if (!same(value[key], original[key])) Object.assign(patch, { [key]: value[key] });
  }
  if ((value.script ?? null) !== (original.check?.script ?? null))
    patch.script = value.script ?? null;
  return patch;
}
/** Whether two readings of an automation hold the same. */
export function sameContent(a: Schedule, b: Schedule) {
  return Object.keys(changes({ ...a, script: a.check?.script ?? null }, b)).length === 0;
}
export function preserve(text: string, original?: string) {
  return original?.replace(/\r\n?/g, "\n") === text ? original : text;
}
