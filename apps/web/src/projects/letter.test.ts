import { expect, test } from "vite-plus/test";
import { projectLetter } from "./letter";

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
  ["", ""],
])('the project "%s" has the letter "%s"', (name, letter) => {
  expect(projectLetter(name)).toBe(letter);
});
