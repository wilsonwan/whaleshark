import { expect, test } from "vite-plus/test";
import { brokenLookups, verifyNamedFiles } from "./apk-named-files.ts";

interface Sample {
  owner: string;
  name: string;
  signature: string;
  registers: number;
  inputs: number;
  isStatic?: boolean;
  code: string[];
}

function listing(...methods: Sample[]) {
  return methods
    .map(({ owner, name, signature, registers, inputs, isStatic = true, code }) =>
      [
        `    #0              : (in ${owner})`,
        `      name          : '${name}'`,
        `      type          : '${signature}'`,
        `      access        : 0x0009 (PUBLIC${isStatic ? " STATIC" : ""})`,
        "      code          -",
        `      registers     : ${registers}`,
        `      ins           : ${inputs}`,
        "      outs          : 2",
        `      insns size    : ${code.length} 16-bit code units`,
        `000100:                                        |[000100] x.${name}:${signature}`,
        ...code.map((line, at) => {
          const address = at.toString(16).padStart(4, "0");
          return `0002${address}: 1c00 4410                   |${address}: ${line}`;
        }),
        "      catches       : (none)",
      ].join("\n"),
    )
    .join("\n\n");
}

const getResource =
  "invoke-virtual {v0, v1}, Ljava/lang/Class;.getResource:(Ljava/lang/String;)Ljava/net/URL; // method@338c";
const open =
  "invoke-virtual {v0, v1}, Landroid/content/res/AssetManager;.open:(Ljava/lang/String;)Ljava/io/InputStream; // method@0441";
const text = (register: string, value: string) =>
  `const-string ${register}, "${value}" // string@6f20`;

const reader = (...code: string[]): Sample => ({
  owner: "La/b;",
  name: "<clinit>",
  signature: "()V",
  registers: 4,
  inputs: 0,
  code: [...code, "return-void"],
});
const problems = (entries: string[], ...methods: Sample[]) =>
  brokenLookups(listing(...methods), new Set(entries)).problems;

test("a name beside a class is looked for in the package the class has in the finished app", () => {
  const code = reader("const-class v0, Lkx3; // type@1044", text("v1", "key.sh"), getResource);
  expect(problems(["io/example/key.sh"], code)).toEqual([
    "La/b;.<clinit>:()V asks for key.sh, which is not in the APK.",
  ]);
  const kept = reader(
    "const-class v0, Lio/example/Keys; // type@1044",
    text("v1", "key.sh"),
    getResource,
  );
  expect(problems(["io/example/key.sh"], kept)).toEqual([]);
});

test("a full name is found whatever the class is called, and only when the file is there", () => {
  const code = reader(
    "const-class v0, Lkx3; // type@1044",
    text("v1", "/io/example/key.sh"),
    getResource,
  );
  expect(problems(["io/example/key.sh"], code)).toEqual([]);
  expect(problems([], code)).toEqual([
    "La/b;.<clinit>:()V asks for io/example/key.sh, which is not in the APK.",
  ]);
});

test("each of the names that branches lead to is looked for", () => {
  const code = reader(
    "if-eqz v2, 0003 // +0003",
    text("v1", "one.json"),
    "goto 0004 // +0002",
    text("v1", "two.json"),
    open,
  );
  expect(problems(["assets/one.json", "assets/two.json"], code)).toEqual([]);
  expect(problems(["assets/two.json"], code)).toEqual([
    "La/b;.<clinit>:()V asks for assets/one.json, which is not in the APK.",
  ]);
  expect(problems(["assets/one.json"], code)).toEqual([
    "La/b;.<clinit>:()V asks for assets/two.json, which is not in the APK.",
  ]);
});

test("a name is followed through a field and a parameter to where it is written", () => {
  const keep: Sample = {
    owner: "La/kind;",
    name: "<init>",
    signature: "(JLjava/lang/String;)V",
    registers: 4,
    inputs: 4,
    isStatic: false,
    code: ["iput-object v3, v0, La/kind;.U:Ljava/lang/String; // field@606d", "return-void"],
  };
  const make = reader(
    text("v3", "kept.txt"),
    "invoke-direct {v0, v1, v2, v3}, La/kind;.<init>:(JLjava/lang/String;)V // method@6e6f",
  );
  const read = reader("iget-object v1, v2, La/kind;.U:Ljava/lang/String; // field@606d", open);
  expect(problems(["assets/kept.txt"], keep, make, read)).toEqual([]);
  expect(problems([], keep, make, read)).toEqual([
    "La/b;.<clinit>:()V asks for assets/kept.txt, which is not in the APK.",
  ]);
});

test("a name that is made while the app runs is refused", () => {
  const code = reader(
    text("v1", "old.txt"),
    "invoke-virtual {v2}, Ljava/lang/StringBuilder;.toString:()Ljava/lang/String; // method@3488",
    "move-result-object v1",
    open,
  );
  expect(problems(["assets/old.txt"], code)).toEqual([
    "La/b;.<clinit>:()V asks for a file whose name the check cannot read.",
  ]);
});

test("a native library must be there for every kind of processor", () => {
  const code = reader(
    text("v0", "path"),
    "invoke-static {v0}, Ljava/lang/System;.loadLibrary:(Ljava/lang/String;)V // method@3490",
  );
  const both = ["lib/x86_64/libpath.so", "lib/arm64-v8a/libpath.so"];
  expect(problems(both, code)).toEqual([]);
  expect(problems(["lib/x86_64/libpath.so", "lib/arm64-v8a/libother.so"], code)).toEqual([
    "La/b;.<clinit>:()V asks for lib/arm64-v8a/libpath.so, which is not in the APK.",
  ]);
});

test("a look for a class file and a file another check proves may find nothing", () => {
  const code = reader(
    text("v1", "org/example/Binder.class"),
    "invoke-virtual {v0, v1}, Ljava/lang/ClassLoader;.getResources:(Ljava/lang/String;)Ljava/util/Enumeration; // method@3399",
    text("v1", "release-key.pub"),
    open,
  );
  expect(brokenLookups(listing(code), new Set(), new Set(["assets/release-key.pub"]))).toEqual({
    found: 2,
    problems: [],
  });
});

test("an APK is read with the tools of the SDK, and one that cannot be read does not pass", () => {
  const missing = listing(reader(text("v1", "words.txt"), open));
  const run = (code: string, status = 0) => {
    const commands: string[] = [];
    const verify = () =>
      verifyNamedFiles(
        "app.apk",
        (command) => {
          commands.push(command);
          return { status, stdout: command === "jar" ? "assets/other.txt\n" : code };
        },
        "/sdk",
      );
    return { commands, verify };
  };
  const { commands, verify } = run(missing);
  expect(verify).toThrow("asks for assets/words.txt, which is not in the APK.");
  expect(commands[1]).toMatch(/^\/sdk\/build-tools\/[^/]+\/dexdump$/);
  expect(run("").verify).toThrow("so it was not read right");
  expect(run(missing, 1).verify).toThrow("Could not read the APK's code.");
});
