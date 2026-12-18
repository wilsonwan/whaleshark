import { expect, test } from "vite-plus/test";
import { projectColours, projectTile } from "./tile";

test("a project's colour comes from the hash Java and Kotlin give its name, read as unsigned", () => {
  expect(projectTile("")).toEqual({ colour: 1, letter: "" });
  expect(projectTile("a").colour).toBe((97 % projectColours) + 1);
  expect(projectTile("hello").colour).toBe((99162322 % projectColours) + 1);
  expect(projectTile("polygenelubricants").colour).toBe((2 ** 31 % projectColours) + 1);
});

test.each([
  ["whaleshark", "W"],
  [".dotfiles", "D"],
  ["3d-viewer", "3"],
  ["école", "É"],
  ["straße", "S"],
  ["ßeta", "S"],
  ["鯨", "鯨"],
  ["🐳", "🐳"],
  ["--", "-"],
])("%s has the letter %s", (name, letter) => {
  expect(projectTile(name).letter).toBe(letter);
});
