import { fileMode, windowsFiles } from "../private-files.ts";
import { createHash, randomUUID } from "node:crypto";
import { chmodSync, lstatSync, renameSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { errorCode } from "@whaleshark/protocol";
import { readBounded } from "../bundle/manifest.ts";
import { MethodError } from "../method-error.ts";
import { fields } from "../pi-rpc.ts";

const limit = 1024 * 1024;
function invalid(message: string): never {
  throw new MethodError(errorCode.invalidParams, message);
}
function decimal(token: string) {
  const [mantissa, exponent] = token.toLowerCase().split("e");
  const [whole, fraction = ""] = mantissa.split(".");
  const digits = (whole + fraction).replace(/^(-?)0+/, "$1");
  const significant = digits.replace(/0+$/, "");
  return (
    significant +
    "e" +
    (Number(exponent ?? 0) - fraction.length + digits.length - significant.length)
  );
}

interface Member {
  start: number;
  end: number;
  before?: number;
  after?: number;
}
interface Scope {
  start: number;
  members: Map<string, Member>;
  last?: Member;
  comma?: number;
}
function inspect(text: string) {
  const stack: Scope[] = [];
  let root: Scope | undefined;
  let providers: Scope | undefined;
  let providerStart = -1;
  let end = 0;
  for (const match of text.matchAll(
    /"(?:[^"\\]|\\.)*"\s*:?|[{}[\],]|-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null/g,
  )) {
    const token = match[0].trimEnd();
    const index = match.index;
    const scope = stack.at(-1);
    if (token === "{" || token === "[") {
      const next: Scope = { start: index + 1, members: new Map() };
      if (!root) root = next;
      if (index === providerStart) providers = next;
      stack.push(next);
    } else if (token === "}" || token === "]" || token === ",") {
      if (scope?.last) {
        scope.last.end = end;
        if (token === ",") scope.last.after = index + 1;
      }
      if (token === ",") scope!.comma = index;
      else stack.pop();
    } else if (token.endsWith(":")) {
      const key = JSON.parse(token.slice(0, -1)) as string;
      if (scope!.members.has(key))
        invalid("Pi’s models.json contains a duplicate key. Remove duplicates before editing it.");
      scope!.last = { start: index, end: index, before: scope!.comma };
      scope!.members.set(key, scope!.last);
      if (scope === root && key === "providers")
        providerStart = index + token.length + text.slice(index + token.length).search(/\S/);
    } else if (/^[-0-9]/.test(token)) {
      const number = Number(token);
      if (
        !Number.isFinite(number) ||
        Object.is(number, -0) ||
        (number !== 0 && decimal(token) !== decimal(String(number))) ||
        (number === 0 && /[1-9]/.test(token.split(/[eE]/)[0]))
      )
        invalid("Pi’s models.json contains a number that cannot be preserved exactly.");
    }
    end = index + token.length;
  }
  return { root: root!, providers };
}

function insert(text: string, scope: Scope, key: string, json: string) {
  return (
    text.slice(0, scope.start) +
    JSON.stringify(key) +
    ":" +
    json +
    (scope.members.size ? "," : "") +
    text.slice(scope.start)
  );
}
function remove(text: string, scope: Scope, key: string) {
  const member = scope.members.get(key)!;
  const start = member.after === undefined ? (member.before ?? member.start) : member.start;
  return text.slice(0, start) + text.slice(member.after ?? member.end);
}

function fingerprint(path: string, text: string) {
  const { dev, ino, birthtimeNs, mtimeNs, mode } = lstatSync(path, { bigint: true });
  const identity = [dev, ino, birthtimeNs].join(":");
  const hash = createHash("sha256")
    .update([identity, mtimeNs, mode, ""].join(":"))
    .update(text)
    .digest("hex");
  return { identity, hash, mode: Number(mode) & 0o777 };
}

function snapshot(path: string) {
  try {
    const text = new TextDecoder("utf8", { fatal: true, ignoreBOM: true }).decode(
      readBounded(path, limit),
    );
    return { text, stamp: fingerprint(path, text) };
  } catch (error) {
    if (fields(error) && error.code === "ENOENT") return undefined;
    return invalid(
      "Cannot read Pi’s models or provider records. Check the file type, size and permissions.",
    );
  }
}

export function readFile(path: string) {
  const original = snapshot(path);
  const text = original?.text ?? "{}";
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    invalid("Pi’s models or provider records contain invalid JSON.");
  }
  if (!fields(value)) invalid("Expected a JSON object in Pi’s models or provider records.");
  function unchanged() {
    const now = snapshot(path);
    if (now?.stamp.hash !== original?.stamp.hash)
      invalid("Pi’s models or provider records changed. Try again.");
  }
  function replace(
    json: string | undefined,
    beforeRename?: (stamp: ReturnType<typeof fingerprint>) => void,
  ) {
    fileMode(path);
    if (json === undefined) {
      unchanged();
      unlinkSync(path);
      return;
    }
    if (Buffer.byteLength(json) > limit) invalid("The provider file would exceed 1 MiB.");
    const temp = path + "." + randomUUID();
    try {
      writeFileSync(temp, json, { flag: "wx", mode: fileMode(temp) });
      if (!windowsFiles()) chmodSync(temp, original?.stamp.mode ?? fileMode(temp)!);
      const stamp = fingerprint(temp, json);
      beforeRename?.(stamp);
      unchanged();
      renameSync(temp, path);
      return stamp;
    } finally {
      rmSync(temp, { force: true });
    }
  }
  return {
    value,
    text,
    scopes: inspect(text),
    exists: !!original,
    stamp: original?.stamp,
    unchanged,
    replace,
  };
}

export function modelsFile(path: string) {
  const file = readFile(path);
  const { text, value, scopes } = file;
  const providers = "providers" in value ? value.providers : {};
  if (!fields(providers)) invalid("Expected a providers object in Pi’s models.json.");
  return {
    ...file,
    providers,
    add(id: string, entry: unknown) {
      const json = JSON.stringify(entry);
      return scopes.providers
        ? insert(text, scopes.providers, id, json)
        : insert(text, scopes.root, "providers", JSON.stringify({ [id]: entry }));
    },
    remove(id: string, created: unknown) {
      if (Object.keys(providers).length === 1) {
        if (created === "file" && Object.keys(value).length === 1) return undefined;
        if (created === "file" || created === "providers")
          return remove(text, scopes.root, "providers");
      }
      return remove(text, scopes.providers!, id);
    },
  };
}
