import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { errorCode, maxMessageLength, skillTextFeature } from "@whaleshark/protocol";
import { beforeEach, expect, onTestFinished, test } from "vite-plus/test";
import { MissingSecretError } from "../variables.ts";
import {
  claudeCodeSkills,
  codexSkills,
  copilotSkills,
  foldersOfProject,
  openCodeSkills,
  piSkills,
} from "./folders.ts";
import { skillsHandlers } from "./handlers.ts";
import { readSkills, readSkillText } from "./read.ts";

let root: string;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "skills-"));
  const made = root;
  onTestFinished(() => rmSync(made, { recursive: true, force: true }));
});

function skill(folder: string, text: string | Buffer = "") {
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
    { name: "named", description: "Behind a link", hint: null, skill: true, canInsertText: true },
    { name: "release", description: null, hint: null, skill: true, canInsertText: true },
    { name: "tidy", description: "Mine", hint: null, skill: true, canInsertText: true },
  ]);
  expect(await names(folders, { namedByFolder: true })).toEqual(["link", "release", "tidy"]);
  expect(await names([join(root, "own/team")], { prefix: "skill:" })).toEqual(["skill:release"]);
});

test("a folder that links to itself ends", async () => {
  skill("own/deep/tidy");
  symlinkSync(join(root, "own"), join(root, "own/deep/again"));
  expect(await names([join(root, "own")])).toEqual(["tidy"]);
});

test("a missing skills folder is empty but a folder that cannot be listed is a lookup failure", async () => {
  const directory = join(root, "private");
  expect(await readSkills([directory], {})).toEqual([]);
  writeFileSync(directory, "Not a folder");
  const failure = {
    code: errorCode.failed,
    message: "Could not read the local skills. Try again.",
  };
  await expect(readSkills([directory], {})).rejects.toMatchObject(failure);
  await expect(readSkillText([directory], {}, "plan")).rejects.toMatchObject(failure);
});

test.each(["first/bad/SKILL.md", "first/loop", "broken"])(
  "an error at %s keeps readable skills available by name and allows a retry",
  async (problem) => {
    skill("first/alpha", described("alpha", "First") + "Earlier");
    skill("first/omega", "Another");
    skill("last/alpha", described("alpha", "Duplicate") + "Later");
    skill("last/plan", "The plan");
    const folders = ["first", "broken", "last"].map((folder) => join(root, folder));
    const broken = join(root, problem);
    mkdirSync(join(root, "first/bad"));
    if (problem === "broken") writeFileSync(broken, "Not a folder");
    else symlinkSync(broken, broken);
    const reported = { name: "plan", description: "Reported", hint: null, skill: true as const };
    const handlers = skillsHandlers({
      adapters: [{ id: "codex", skills: { folders: () => folders } }],
      home: root,
      commands: () => ({ known: true, commands: [reported] }),
      environment: async () => ({}),
      variables: () => ({ env: {}, secrets: [] }),
      folder: async () => ({ path: root, trusted: false }),
    });
    const params = { agent: "codex", target: { project: "p" } };
    const session = { agent: "codex", target: { session: "s" } };
    const call = { features: [skillTextFeature] };
    const skills = ["alpha", "omega", "plan"].map((name) => ({
      name,
      description: name === "alpha" ? "First" : null,
      hint: null,
      skill: true,
    }));
    const localFailure = "Could not read the local skills. Try again.";
    expect(await handlers["skills.list"](params, call)).toEqual({ skills, localFailure });
    expect(await handlers["skills.list"](params, {})).toEqual({ skills });
    expect(await handlers["skills.list"](session, call)).toEqual({
      skills: [reported],
      localFailure,
    });
    await expect(handlers["skills.read"]({ ...params, name: "plan" }, call)).rejects.toMatchObject({
      code: errorCode.failed,
      message: localFailure,
    });
    renameSync(broken, join(root, "aside"));
    expect(await handlers["skills.list"](params, call)).toEqual({
      skills: skills.map((skill) => ({ ...skill, canInsertText: true })),
    });
    expect(await handlers["skills.read"]({ ...params, name: "plan" }, call)).toEqual({
      text: "The plan",
    });
  },
);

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
    { name: "tidy", description: "It's #1", hint: null, skill: true, canInsertText: true },
  ]);
});

test("the picker keeps quotes and Markdown headings in block descriptions", async () => {
  skill("own/tidy", described("tidy", '|-\n  "Tidy files"\n  # Usage\n  Run "tidy"'));
  const [command] = await readSkills([join(root, "own")], {});
  expect(command?.description).toBe('"Tidy files" # Usage Run "tidy"');
});

test("the first matching file supplies the body, with the adapter's name and prefix", async () => {
  const folders = [join(root, "own"), join(root, "project")];
  const body = "\r\n# Plan\r\n\r\n    do this\r\n---\r\n" + "🌊".repeat(6000) + "\r\n";
  skill("own/a", "\uFEFF--- \r\nname: report\r\ndescription: First\r\n---\t\r\n" + body);
  skill("own/b", described("report", "Second") + "Second");
  skill("project/report", "Third");
  const how = { prefix: "skill:" };
  expect(await names(folders, how)).toEqual(["skill:report"]);
  expect(await readSkillText(folders, how, "skill:report")).toBe(body);
  expect(await readSkillText(folders, { namedByFolder: true }, "a")).toBe(body);
  expect(await readSkillText(folders.toReversed(), {}, "report")).toBe("Third");
  for (const name of ["report", "skill:Report", "skill:a", "../own/a", "skill:../own/b"]) {
    await expect(readSkillText(folders, how, name)).rejects.toMatchObject({
      code: errorCode.notFound,
    });
  }
});

test("without front matter only the opening byte order mark goes away", async () => {
  const body = "  *Keep this*\n\n---\n# Next section\n";
  skill("own/plain", "\uFEFF" + body);
  expect(await readSkillText([join(root, "own")], {}, "plain")).toBe(body);
});

test("only current, visible, regular files can be read", async () => {
  const folders = [join(root, "own")];
  skill("own/visible", "An instruction");
  skill("own/.hidden", "An instruction");
  skill("own/agent", "---\nuser-invocable: false\n---\nAn instruction");
  mkdirSync(join(root, "own/directory/SKILL.md"), { recursive: true });
  expect(await names(folders)).toEqual(["visible"]);
  renameSync(join(root, "own/visible/SKILL.md"), join(root, "aside"));
  for (const name of ["visible", ".hidden", "agent", "directory", "../aside"]) {
    await expect(readSkillText(folders, {}, name)).rejects.toMatchObject({
      code: errorCode.notFound,
    });
  }
  skill("own/visible", "---\nuser-invocable: false\n---\nAn instruction");
  await expect(readSkillText(folders, {}, "visible")).rejects.toMatchObject({
    code: errorCode.notFound,
  });
});

test("a whole message of four-byte characters fits but a longer body or file fails in full", async () => {
  const folders = [join(root, "own")];
  const body = "🐋".repeat(maxMessageLength);
  skill("own/full", described("full", "Long") + body);
  expect(await readSkillText(folders, {}, "full")).toBe(body);
  for (const text of [body + "!", "a".repeat(maxMessageLength + 1), "x".repeat(512 * 1024)]) {
    skill("own/full", text);
    await expect(readSkillText(folders, {}, "full")).rejects.toMatchObject({
      code: errorCode.tooLarge,
    });
  }
});

test("a missing body, binary data and invalid UTF-8 fail without exposing file contents", async () => {
  const folders = [join(root, "own")];
  for (const text of [
    "  \r\n",
    described("bad", "Private") + "\t",
    "---\nname: bad\ndescription: Private",
    "Private\0content",
    Buffer.concat([Buffer.from("Private".repeat(3000)), Buffer.from([0xff])]),
  ]) {
    skill("own/bad", text);
    await expect(readSkillText(folders, {}, "bad")).rejects.toMatchObject({
      code: errorCode.failed,
      message: expect.not.stringContaining("Private"),
    });
  }
});

test("a read rechecks trust and the first visible file for project and session targets", async () => {
  const home = join(root, "home");
  const project = join(root, "shop");
  mkdirSync(join(project, ".git"), { recursive: true });
  skill("shop/.pi/skills/pack", described("pack", "Project") + "Team instructions");
  skill("shop/.agents/skills/pack", described("pack", "Later") + "Later instructions");
  skill("home/skills/mine", "Home instructions");
  let trusted = true;
  const handlers = skillsHandlers({
    adapters: [{ id: "pi", skills: piSkills(() => home) }],
    home,
    commands: () => undefined,
    environment: async () => ({}),
    variables: () => ({ env: {}, secrets: [] }),
    folder: async () => ({ path: project, trusted }),
  });
  const call = { features: [skillTextFeature] };
  for (const target of [{ project: "p" }, { session: "s" }]) {
    const params = { agent: "pi", target };
    const read = (name: string) => handlers["skills.read"]({ ...params, name }, call);
    trusted = true;
    const { skills } = await handlers["skills.list"](params, call);
    expect(skills.map((row) => row.name)).toEqual(["skill:mine", "skill:pack"]);
    expect(skills[1]).toEqual({
      name: "skill:pack",
      skill: true,
      description: "Project",
      hint: null,
      canInsertText: true,
    });
    expect(await read("skill:pack")).toEqual({ text: "Team instructions" });
    await expect(read("pack")).rejects.toMatchObject({ code: errorCode.notFound });
    const older = await handlers["skills.list"](params, {});
    expect(older.skills[1]).not.toHaveProperty("canInsertText");
    await expect(
      handlers["skills.read"]({ ...params, name: "skill:pack" }, {}),
    ).rejects.toMatchObject({
      code: errorCode.unsupported,
    });
    trusted = false;
    await expect(read("skill:pack")).rejects.toMatchObject({ code: errorCode.notFound });
    expect(await read("skill:mine")).toEqual({ text: "Home instructions" });
    expect((await handlers["skills.list"](params, call)).skills).toEqual([skills[0]]);
  }
});

test("unreadable agent variables never substitute a skill from the inherited home", async () => {
  skill("configured/skills/plan", "Configured instructions");
  skill("inherited/skills/plan", "Other instructions");
  const plan = { name: "plan", description: "Reported", hint: null, skill: true as const };
  let available = true;
  const handlers = skillsHandlers({
    adapters: [{ id: "codex", skills: codexSkills }],
    home: join(root, "home"),
    commands: () => ({ known: true, commands: [plan] }),
    environment: async () => ({ CODEX_HOME: join(root, "inherited") }),
    variables: () => {
      if (!available) throw new MissingSecretError("PRIVATE_SETTING");
      return { env: { CODEX_HOME: join(root, "configured") }, secrets: [] };
    },
    folder: async () => ({ path: root, trusted: false }),
  });
  const call = { features: [skillTextFeature] };
  const params = { agent: "codex", target: { session: "s" } };
  const read = () => handlers["skills.read"]({ ...params, name: "plan" }, call);
  expect(await handlers["skills.list"](params, call)).toEqual({
    skills: [{ ...plan, canInsertText: true }],
  });
  available = false;
  const message = "Could not find the agent's skill folders. Try again.";
  const failure = { code: errorCode.failed, message };
  await expect(read()).rejects.toMatchObject(failure);
  expect(await handlers["skills.list"](params, call)).toEqual({
    skills: [plan],
    localFailure: message,
  });
  expect(await handlers["skills.list"](params, {})).toEqual({ skills: [plan] });
  await expect(
    handlers["skills.list"]({ agent: "codex", target: { project: "p" } }, call),
  ).rejects.toMatchObject(failure);
  available = true;
  expect(await read()).toEqual({ text: "Configured instructions" });
});

test("an enabled list keeps its descriptions and excludes disabled or remote-only files from reads", async () => {
  const entry = (name: string) => ({
    name,
    description: "Reported",
    hint: null,
    skill: true as const,
  });
  let enabled = ["remote", "local"];
  let own = join(root, "configured");
  let available = true;
  const handlers = skillsHandlers({
    adapters: [{ id: "codex", skills: codexSkills }],
    home: join(root, "home"),
    commands: () => ({ known: true, commands: enabled.map(entry) }),
    environment: async () => {
      if (!available) throw new Error("Private environment detail");
      return { CODEX_HOME: join(root, "inherited") };
    },
    variables: () => ({ env: { CODEX_HOME: own }, secrets: [] }),
    folder: async () => ({ path: join(root, "project"), trusted: false }),
  });
  skill("configured/skills/local", described("local", "On disk") + "Personal");
  skill("configured/skills/disabled", "Disabled");
  skill("inherited/skills/remote", "Different environment");
  skill("project/.agents/skills/remote", "Untrusted");
  const call = { features: [skillTextFeature] };
  const params = { agent: "codex", target: { session: "s" } };
  const read = (name: string) => handlers["skills.read"]({ ...params, name }, call);
  expect(await handlers["skills.list"](params, call)).toEqual({
    skills: [{ ...entry("local"), canInsertText: true }, entry("remote")],
  });
  expect(await read("local")).toEqual({ text: "Personal" });
  await expect(read("remote")).rejects.toMatchObject({ code: errorCode.notFound });
  await expect(read("disabled")).rejects.toMatchObject({ code: errorCode.notFound });
  own = join(root, "inherited");
  await expect(read("local")).rejects.toMatchObject({ code: errorCode.notFound });
  expect(await read("remote")).toEqual({ text: "Different environment" });
  available = false;
  expect(await handlers["skills.list"](params, {})).toEqual({
    skills: [entry("local"), entry("remote")],
  });
  expect(await handlers["skills.list"](params, call)).toEqual({
    skills: [entry("local"), entry("remote")],
    localFailure: "Could not find the agent's skill folders. Try again.",
  });
  await expect(read("remote")).rejects.toMatchObject({
    code: errorCode.failed,
    message: expect.not.stringContaining("Private"),
  });
  enabled = [];
  expect(await handlers["skills.list"](params, call)).toEqual({ skills: [] });
  await expect(read("remote")).rejects.toMatchObject({ code: errorCode.notFound });
});
