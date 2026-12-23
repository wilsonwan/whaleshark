import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { buildTool } from "./apk-certificate.ts";
import { keyNames } from "./release-manifest.ts";

const listingLimit = 500 * 1024 * 1024;

type Value = { text: string } | { type: string } | "unknown";
interface Line {
  address: string;
  operation: string;
  rest: string;
}
interface Method {
  name: string;
  start: number;
  lines: Line[];
  registers: number;
  inputs: string[];
}
interface Lookup {
  kind: "class" | "loader" | "asset" | "library";
  argument: number;
}

const lookups = new Map<string, Lookup>([
  ...["getResource", "getResourceAsStream"].map(
    (name) => [`Ljava/lang/Class;.${name}`, { kind: "class", argument: 1 }] as const,
  ),
  ...["getResource", "getResourceAsStream", "getResources"].map(
    (name) => [`Ljava/lang/ClassLoader;.${name}`, { kind: "loader", argument: 1 }] as const,
  ),
  ...["getSystemResource", "getSystemResourceAsStream", "getSystemResources"].map(
    (name) => [`Ljava/lang/ClassLoader;.${name}`, { kind: "loader", argument: 0 }] as const,
  ),
  ...["open", "openFd"].map(
    (name) =>
      [`Landroid/content/res/AssetManager;.${name}`, { kind: "asset", argument: 1 }] as const,
  ),
  ["Ljava/lang/System;.loadLibrary", { kind: "library", argument: 0 }],
]);

const writesNothing =
  /^(?:nop|return|throw|goto|if-|iput|sput|aput|invoke-|monitor-|check-cast|fill-array|packed-switch|sparse-switch|array-data)/;
const endsHere = /^(?:return|throw|goto)/;

function parameterTypes(signature: string) {
  const list = /^\(([^)]*)\)/.exec(signature)?.[1] ?? "";
  return list.match(/\[*(?:L[^;]+;|[A-Z])/g) ?? [];
}

/** The registers of a call, as `{v0, v1}` lists them. A wide value takes two. */
const operands = (rest: string) => /\{([^}]*)\}/.exec(rest)?.[1]?.split(", ").filter(Boolean) ?? [];

const unreadable = () => new Error("Could not read the listing of the APK's code.");

/** Reads what `dexdump -d` prints, as far as it takes to follow a string to where it is used. */
class Listing {
  private readonly text: string;
  private readonly methods = new Map<number, Method>();

  constructor(text: string) {
    this.text = text;
  }

  private methodAt(position: number): Method {
    let mark = position;
    let signature: string | undefined;
    do {
      mark = this.text.lastIndexOf("|[", mark - 1);
      if (mark < 0) throw unreadable();
      signature = /^\|\[[0-9a-f]+\] .*?:(\(.*)/.exec(
        this.text.slice(mark, this.text.indexOf("\n", mark)),
      )?.[1];
    } while (signature === undefined);
    const known = this.methods.get(mark);
    if (known) return known;
    const title = this.text.slice(this.text.lastIndexOf("(in L", mark), mark);
    const registers = /registers\s*: (\d+)/.exec(title);
    const inputs = /\bins\s*: (\d+)/.exec(title);
    const access = /access\s*: 0x[0-9a-f]+ \(([^)]*)\)/.exec(title)?.[1];
    const owner = /^\(in (L[^;]+;)\)/.exec(title)?.[1];
    const name = /name\s*: '([^']*)'/.exec(title)?.[1];
    if (!registers || !inputs || access === undefined || !owner || !name) throw unreadable();
    const lines: Line[] = [];
    let at = this.text.indexOf("\n", mark) + 1;
    for (;;) {
      const end = this.text.indexOf("\n", at);
      const found = /^[0-9a-f]+:[^|]*\|([0-9a-f]{4,}): (\S+) ?(.*)$/.exec(
        this.text.slice(at, end < 0 ? undefined : end),
      );
      if (found) lines.push({ address: found[1]!, operation: found[2]!, rest: found[3]! });
      else if (/^ {6}catches /.test(this.text.slice(at, at + 20)) || end < 0) break;
      at = end + 1;
    }
    const types = [
      ...(access.split(" ").includes("STATIC") ? [] : [owner]),
      ...parameterTypes(signature),
    ];
    const method = {
      name: `${owner}.${name}:${signature}`,
      start: mark,
      lines,
      registers: Number(registers[1]),
      inputs: types.flatMap((type) => (type === "J" || type === "D" ? [type, ""] : [type])),
    };
    if (method.inputs.length !== Number(inputs[1])) throw unreadable();
    this.methods.set(mark, method);
    return method;
  }

  /** Every line that holds `part` after its operation, with the method it is in. */
  private *uses(part: string, operation: RegExp) {
    let from = 0;
    for (;;) {
      const position = this.text.indexOf(part, from);
      if (position < 0) return;
      const end = this.text.indexOf("\n", position);
      from = end < 0 ? this.text.length : end;
      const line = this.text.slice(this.text.lastIndexOf("\n", position) + 1, from);
      const found = /^[0-9a-f]+:[^|]*\|([0-9a-f]{4,}): (\S+) /.exec(line);
      if (!found || !operation.test(found[2]!)) continue;
      const method = this.methodAt(position);
      yield { method, index: method.lines.findIndex(({ address }) => address === found[1]) };
    }
  }

  /** Every call of a method whose name starts with `target`, up to its `:`. */
  calls(target: string) {
    return this.uses(`}, ${target}:`, /^invoke-/);
  }

  /** What `register` can hold just before the line at `index`. */
  values(method: Method, index: number, register: string, seen = new Set<string>()): Value[] {
    const place = `${method.start} ${index} ${register}`;
    if (seen.has(place)) return [];
    seen.add(place);
    if (index === 0) {
      const input = Number(register.slice(1)) - (method.registers - method.inputs.length);
      return input < 0 ? ["unknown"] : this.arguments(method, input, seen);
    }
    const { address } = method.lines[index]!;
    const jump = new RegExp(`(?:^|, )${address} //`);
    const origins = method.lines.flatMap(({ operation, rest }, origin) =>
      /^(?:goto|if-)/.test(operation) && jump.test(rest) ? [origin] : [],
    );
    const before = method.lines[index - 1]!;
    if (!endsHere.test(before.operation)) origins.push(index - 1);
    if (origins.length === 0) return ["unknown"];
    return [...new Set(origins)].flatMap((origin) => this.after(method, origin, register, seen));
  }

  private after(method: Method, index: number, register: string, seen: Set<string>): Value[] {
    const { operation, rest } = method.lines[index]!;
    if (writesNothing.test(operation) || rest.split(/[, ]/, 1)[0] !== register)
      return this.values(method, index, register, seen);
    if (operation.startsWith("const-string")) {
      const text = /^v\d+, "(.*)" \/\/ string@/.exec(rest)?.[1];
      return [text === undefined ? "unknown" : { text }];
    }
    if (operation === "const-class") return [{ type: /^v\d+, (\S+)/.exec(rest)?.[1] ?? "" }];
    const source = operation.startsWith("move-object") && /^v\d+, (v\d+)/.exec(rest)?.[1];
    if (source) return this.values(method, index, source, seen);
    if (operation === "iget-object" || operation === "sget-object") {
      const field = /(L[^;]+;\.[^:]+:\S+)/.exec(rest)?.[1];
      return field ? this.stored(field, seen) : ["unknown"];
    }
    return ["unknown"];
  }

  private stored(field: string, seen: Set<string>): Value[] {
    const found = [...this.uses(`, ${field} `, /^[is]put-object$/)].flatMap(({ method, index }) =>
      this.values(method, index, method.lines[index]!.rest.split(",", 1)[0]!, seen),
    );
    return found.length ? found : ["unknown"];
  }

  private arguments(method: Method, input: number, seen: Set<string>): Value[] {
    const found = [...this.uses(`}, ${method.name} `, /^invoke-/)].flatMap((call) =>
      this.values(
        call.method,
        call.index,
        operands(call.method.lines[call.index]!.rest)[input]!,
        seen,
      ),
    );
    return found.length ? found : ["unknown"];
  }
}

function filesOf(kind: Lookup["kind"], name: string, owners: Value[], abis: string[]) {
  switch (kind) {
    case "asset":
      return ["assets/" + name];
    case "library":
      return abis.map((abi) => `lib/${abi}/lib${name}.so`);
    case "loader":
      return [name];
    case "class":
      if (name.startsWith("/")) return [name.slice(1)];
      return owners.map((owner) =>
        typeof owner === "object" && "type" in owner
          ? owner.type.slice(1, owner.type.lastIndexOf("/") + 1) + name
          : undefined,
      );
  }
}

/**
 * Finds every place where the code asks for a file of the app by name, and says what is wrong with
 * it: the APK has no such file, or the name cannot be read from the code. `entries` are the files of
 * the APK and `provenElsewhere` those that may be missing because another check looks at them.
 */
export function brokenLookups(
  code: string,
  entries: ReadonlySet<string>,
  provenElsewhere: ReadonlySet<string> = new Set(),
) {
  const listing = new Listing(code);
  const abis = [
    ...new Set([...entries].flatMap((entry) => /^lib\/([^/]+)\//.exec(entry)?.[1] ?? [])),
  ];
  const problems = new Set<string>();
  let found = 0;
  for (const [target, { kind, argument }] of lookups) {
    for (const { method, index } of listing.calls(target)) {
      found++;
      const registers = operands(method.lines[index]!.rest);
      const owners = kind === "class" ? listing.values(method, index, registers[0]!) : [];
      for (const value of listing.values(method, index, registers[argument]!)) {
        const files =
          typeof value === "object" && "text" in value
            ? filesOf(kind, value.text, owners, abis)
            : [undefined];
        for (const file of files) {
          if (file === undefined)
            problems.add(`${method.name} asks for a file whose name the check cannot read.`);
          // An APK holds no class files, so code that asks for one only looks whether it is there.
          else if (!entries.has(file) && !provenElsewhere.has(file) && !file.endsWith(".class"))
            problems.add(`${method.name} asks for ${file}, which is not in the APK.`);
        }
      }
    }
  }
  return { found, problems: [...problems] };
}

type Run = (
  command: string,
  args: string[],
  options: { maxBuffer: number; encoding: "latin1" },
) => { status: number | null; stdout: string };

/** Checks that the finished APK holds every file that its code asks for by name. */
export function verifyNamedFiles(
  apk: string,
  run: Run = spawnSync,
  home = process.env.ANDROID_HOME,
) {
  const read = (command: string, args: string[]) => {
    const result = run(command, args, { maxBuffer: listingLimit, encoding: "latin1" });
    if (result.status !== 0) throw new Error("Could not read the APK's code.");
    return result.stdout;
  };
  const path = resolve(apk);
  const entries = new Set(read("jar", ["tf", path]).split(/\r?\n/));
  const keys = new Set(Object.values(keyNames).map((name) => "assets/" + name));
  const { found, problems } = brokenLookups(
    read(buildTool(home, "dexdump"), ["-d", path]),
    entries,
    keys,
  );
  if (found === 0) throw new Error("The APK's code asks for no file, so it was not read right.");
  if (problems.length)
    throw new Error(["The app would not find its own files:", ...problems].join("\n"));
}
