import { expect, test } from "vite-plus/test";
import { methodExamples } from "./examples.ts";
import { mcpDefinitionSchema } from "./mcp.ts";
import { methods } from "./methods.ts";
import { clientPathSchema, maxPathLength } from "./paths.ts";
import { projectsFolderSchema, worktreeFolderSchema } from "./worktrees.ts";

const networkPaths = [
  "\\\\?\\C:\\..\\UNC\\server\\share",
  "\\\\?\\C:\\.\\notes",
  "\\\\?\\D:/Code/..",
  "\\\\?/C:\\Code",
  "\\\\.\\UNC\\server\\share\\x.exe",
  "\\\\?\\GLOBALROOT\\Device\\Mup\\server\\share\\x.exe",
  "\\\\server\\\\share\\x.exe",
  "\\\\s/h/x",
  "\\\\server",
  "\\\\server\\share",
  "\\\\server/share/Code",
  "\\\\?\\UNC\\server\\share\\Code",
];
const drivePaths = [
  "C:\\..\\..",
  "\\\\?\\C:\\.hidden\\file..",
  "C:\\",
  "C:\\Users\\Ada\\Code\\",
  "d:/Code",
  "\\\\?\\D:\\Code",
];

test("a client path keeps its spelling and character limit", () => {
  for (const path of [...drivePaths, "~\\", "~\\Code", "~/a\\b", "//server/share", "C:/a\tb"])
    expect(clientPathSchema.parse(path)).toBe(path);
  const longest = "C:/" + "🐋".repeat(maxPathLength - 3);
  expect(clientPathSchema.parse(longest)).toBe(longest);
  for (const path of ["C:", "C:Code", "\\Code", "C:/a\0b", "~\\a\0", longest + "b"])
    expect(clientPathSchema.safeParse(path).success).toBe(false);
});

test("folder settings keep their byte limit, control character and home rules", () => {
  const longest = "C:/x" + "é".repeat((maxPathLength - 4) / 2);
  for (const schema of [worktreeFolderSchema, projectsFolderSchema]) {
    for (const path of [...drivePaths, longest]) expect(schema.parse(path)).toBe(path);
    for (const path of ["C:", "C:Code", "~", "~/", "~\\", "C:/a\tb", "d:\\b\0", longest + "x"])
      expect(schema.safeParse(path).success, path).toBe(false);
  }
  for (const path of ["~/Code", "~\\Code", "~/\\name"]) {
    expect(projectsFolderSchema.parse(path)).toBe(path);
    expect(worktreeFolderSchema.safeParse(path).success).toBe(false);
  }
  for (const path of ["~//Code", "~\\\\Code", "~\\/Code", "~\\Code\n"])
    expect(projectsFolderSchema.safeParse(path).success).toBe(false);
});

const transport = (command: string) => ({
  kind: "command",
  command,
  args: [],
  env: {},
  secretEnv: [],
});
const definition = (command: string) => ({
  name: "tool",
  enabled: true,
  transport: transport(command),
});
const clone = methods["clones.subscribe"].result.parse(methodExamples["clones.subscribe"].result[0])
  .clones[0];

test("stored command names with backslashes remain readable", () => {
  const stored = definition("\\\\server\\share\\tool");
  expect(mcpDefinitionSchema.parse(stored)).toEqual(stored);
  const name = definition("my\\tool");
  expect(methods["mcp.add"].params.parse(name)).toEqual(name);
});

const cases = [
  ["folders.list", methods["folders.list"].params, (path: string) => ({ path })],
  ["projects.add", methods["projects.add"].params, (path: string) => ({ path })],
  [
    "projects.create",
    methods["projects.create"].params,
    (parent: string) => ({ name: "api", parent }),
  ],
  [
    "projects.freeName",
    methods["projects.freeName"].params,
    (parent: string) => ({ name: "api", parent }),
  ],
  [
    "projects.clone",
    methods["projects.clone"].params,
    (parent: string) => ({ url: clone.url, parent }),
  ],
  [
    "worktree folder",
    methods["settings.update"].params,
    (worktreeFolder: string) => ({ worktreeFolder }),
  ],
  [
    "projects folder",
    methods["settings.update"].params,
    (projectsFolder: string) => ({ projectsFolder }),
  ],
  [
    "clone result",
    methods["clones.subscribe"].result,
    (parent: string) => ({ clones: [{ ...clone, parent }] }),
  ],
  ["mcp.add", methods["mcp.add"].params, definition],
  [
    "mcp.update",
    methods["mcp.update"].params,
    (path: string) => ({ id: "tool", transport: transport(path) }),
  ],
  [
    "hub.mcpAdd",
    methods["hub.mcpAdd"].params,
    (path: string) => ({ ...definition(path), computers: null, by: "0123456789ab" }),
  ],
] as const;

for (const [name, schema, example] of cases) {
  test(name + " accepts drive paths unchanged and explains why it refuses network paths", () => {
    for (const path of drivePaths) expect(schema.parse(example(path))).toEqual(example(path));
    for (const path of networkPaths) {
      const result = schema.safeParse(example(path));
      expect(result.error?.issues, path).toHaveLength(1);
      expect(result.error?.issues[0].message).toMatch(/network paths are not supported/i);
    }
  });
}

test("a reported clone parent must be absolute and free of control characters", () => {
  for (const parent of ["~/Code", "~\\Code", "D:Code", "C:/Code\n"]) {
    const result = { clones: [{ ...clone, parent }] };
    expect(methods["clones.subscribe"].result.safeParse(result).success).toBe(false);
  }
});

test("update and move guards can compare a previously stored command", () => {
  for (const command of ["\\\\server\\share\\tool", "\\\\.\\UNC\\s\\h", "\\\\?\\C:\\..\\tool"]) {
    const ifUnchanged = definition(command);
    const move = { server: "tool", to: null, ifUnchanged };
    const edit = { id: "tool", transport: transport("fixed"), ifUnchanged };
    expect(methods["hub.mcpMove"].params.parse(move)).toEqual(move);
    expect(methods["mcp.update"].params.parse(edit)).toEqual(edit);
  }
});
