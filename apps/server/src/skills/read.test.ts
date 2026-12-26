import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, onTestFinished, test } from "vite-plus/test";
import {
  claudeCodeSkills,
  codexSkills,
  copilotSkills,
  foldersOfProject,
  openCodeSkills,
  piSkills,
} from "./folders.ts";
import { readSkills } from "./read.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "skills-"));
  const made = root;
  onTestFinished(() => rmSync(made, { recursive: true, force: true }));
});

function skill(folder: string, text = "") {
  mkdirSync(join(root, folder), { recursive: true });
  writeFileSync(join(root, folder, "SKILL.md"), text);
}

const described = (name: string, description: string) =>
  `---\nname: ${name}\ndescription: ${description}\n---\n`;
const names = async (folders: string[], how = {}) =>
  (await readSkills(folders, how)).map(({ name }) => name);

test("skills are found in folders of folders and behind links, by name, and the earlier folder wins", async () => {
  skill("own/tidy", described("tidy", "Mine"));
  skill("own/team/release");
  skill("own/team/release/inner");
  skill("own/.hidden");
  skill("own/node_modules/package");
  skill("elsewhere/linked", described("named", "Behind a link"));
  symlinkSync(join(root, "elsewhere/linked"), join(root, "own/link"));
  skill("project/tidy", described("tidy", "Theirs"));
  skill("project/a b");
  const folders = [join(root, "own"), join(root, "missing"), join(root, "project")];
  expect(await readSkills(folders, {})).toEqual([
    { name: "named", description: "Behind a link", hint: null, skill: true },
    { name: "release", description: null, hint: null, skill: true },
    { name: "tidy", description: "Mine", hint: null, skill: true },
  ]);
  expect(await names(folders, { namedByFolder: true })).toEqual(["link", "release", "tidy"]);
  expect(await names([join(root, "own/team")], { prefix: "skill:" })).toEqual(["skill:release"]);
});

test("a folder that links to itself ends", async () => {
  skill("own/deep/tidy");
  symlinkSync(join(root, "own"), join(root, "own/deep/again"));
  expect(await names([join(root, "own")])).toEqual(["tidy"]);
});

test("the folders of a project go up to the top of its repository", async () => {
  mkdirSync(join(root, "repo/apps/web"), { recursive: true });
  const web = join(root, "repo/apps/web");
  expect(await foldersOfProject(web)).toEqual([web]);
  mkdirSync(join(root, "repo/.git"));
  expect(await foldersOfProject(web)).toEqual([web, join(root, "repo/apps"), join(root, "repo")]);
});

test("each agent looks where its own settings say, and only at home without a project", () => {
  const env = {
    HOME: "/h",
    CLAUDE_CONFIG_DIR: "/c",
    CODEX_HOME: "/x",
    XDG_CONFIG_HOME: "/g",
  };
  const agents = [
    claudeCodeSkills,
    codexSkills,
    openCodeSkills,
    copilotSkills,
    piSkills(() => "/pi"),
  ];
  expect(agents.map((agent) => agent.folders("/other", env, []))).toEqual([
    ["/c/skills"],
    ["/h/.agents/skills", "/x/skills"],
    ["/g/opencode/skills", "/h/.agents/skills", "/h/.claude/skills"],
    ["/h/.copilot/skills", "/h/.agents/skills"],
    ["/pi/skills", "/h/.agents/skills"],
  ]);
  for (const agent of agents) {
    const all = agent.folders("/other", env, ["/p"]);
    expect(all.some((folder) => folder.startsWith("/p/"))).toBe(true);
  }
});

test("the picker gets a quoted command name without the YAML comment", async () => {
  skill("own/files", described('"tidy" # command name', "'It''s #1' # note"));
  expect(await readSkills([join(root, "own")], {})).toEqual([
    { name: "tidy", description: "It's #1", hint: null, skill: true },
  ]);
});

test("the picker keeps quotes and Markdown headings in block descriptions", async () => {
  skill("own/tidy", described("tidy", '|-\n  "Tidy files"\n  # Usage\n  Run "tidy"'));
  const [command] = await readSkills([join(root, "own")], {});
  expect(command?.description).toBe('"Tidy files" # Usage Run "tidy"');
});
