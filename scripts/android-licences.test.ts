import { expect, test } from "vite-plus/test";
import { libraryEntries, type Library, type Project } from "./android-licences-list.ts";

const known: Project[] = [
  {
    name: "Example",
    artifacts: ["org.example.*"],
    licence: "Apache-2.0",
    source: "https://example.com",
    texts: ["apache-2.0.txt"],
  },
];
const library = (id: string, more: Partial<Library> = {}): Library => ({
  id,
  notices: [],
  ...more,
});

test("libraries are one entry by project, with their versions and the notices inside them", () => {
  const [entry, ...others] = libraryEntries(
    [
      library("org.example:b:2.0"),
      library("org.example:b:2.0"),
      library("org.example.sub:a:1.0", { notices: ["A notice"] }),
    ],
    known,
  );
  expect(others).toEqual([]);
  expect(entry).toMatchObject({
    name: "Example",
    covers: ["org.example.sub:a:1.0", "org.example:b:2.0"],
  });
  expect(entry).not.toHaveProperty("version");
  expect(entry!.text).toMatch(/^\s*Apache License[^]*A notice$/);
});

test.each([
  [
    "a library that no project covers",
    [library("org.other:a:1")],
    "org.other:a:1 is in 0 projects",
  ],
  ["a project that matches nothing", [], "Example matches nothing"],
])("%s fails", (_name, libraries, message) => {
  expect(() => libraryEntries(libraries, known)).toThrow(message);
});
