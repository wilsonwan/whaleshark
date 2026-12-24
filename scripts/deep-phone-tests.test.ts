import { existsSync, globSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { afterEach, expect, test } from "vite-plus/test";
import { deepPhoneTests, gradleArguments, runDeepPhoneTests } from "./deep-phone-tests.ts";
import { removeTree } from "./test-runner.ts";

const roots: string[] = [];
afterEach(() => roots.splice(0).forEach(removeTree));

function phoneApp() {
  const root = mkdtempSync(join(tmpdir(), "ws-deep-phone-"));
  roots.push(root);
  const write = (path: string, text = "") => {
    const file = join(root, "apps/android", path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
    return file;
  };
  write("saved/src/test/kotlin/SyncDeepTest.kt");
  write("saved/src/test/kotlin/SyncTest.kt");
  write("app/src/test/kotlin/ScreenDeepTest.kt");
  return { root, write };
}

const report = `<testsuite name="a.SyncDeepTest">
  <testcase name="syncs" classname="a.SyncDeepTest" time="1.0"/>
  <testcase name="meets" classname="a.SyncDeepTest" time="1.0">
    <failure message="no">no</failure>
  </testcase>
  <testcase name="waits" classname="a.SyncDeepTest" time="0.0">
    <skipped/>
  </testcase>
</testsuite>`;

test("runs the second group of each part that has one, also when nothing changed", () => {
  expect(gradleArguments(deepPhoneTests(phoneApp().root))).toEqual([
    "-Pwhaleshark.testGroup=deep",
    "--continue",
    ":app:testDebugUnitTest",
    "--rerun",
    ":saved:test",
    "--rerun",
  ]);
});

test("the list comes last, without failures of an earlier run, and nothing stays in the temporary folder", async () => {
  const { root, write } = phoneApp();
  const earlier = write("app/build/test-results/test/TEST-a.ScreenDeepTest.xml", report);
  const printed: string[] = [];
  let folder = "";
  const exitCode = await runDeepPhoneTests(
    root,
    (_args, env) => {
      folder = env.TMPDIR!;
      expect(existsSync(folder)).toBe(true);
      write("saved/build/test-results/test/TEST-a.SyncDeepTest.xml", report);
      return Promise.resolve(1);
    },
    (text) => printed.push(text),
  );
  expect(exitCode).toBe(1);
  expect(printed).toEqual(["\nSkipped on this computer: 1\nFailed: 1\n- a.SyncDeepTest: meets"]);
  expect([folder, earlier].map((path) => existsSync(path))).toEqual([false, false]);
});

test("the name of a file tells the group of the test classes in it", () => {
  for (const file of globSync("apps/android/*/src/test/**/*.kt")) {
    const isDeep = basename(file).endsWith("DeepTest.kt");
    const classes = readFileSync(file, "utf8").matchAll(/^(?:\w+ )*class (\w+Test)\b/gm);
    for (const [, name] of classes)
      expect(name!.endsWith("DeepTest"), `${file}: ${name}`).toBe(isDeep);
  }
});
