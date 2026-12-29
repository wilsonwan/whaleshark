import { describe, expect, test } from "vite-plus/test";
import { lengthAfterScheme, linkedProject, projectLink, projectPieces } from "./project-link";

const id = "Qa2Ws3Ed4Rf5Tg6Yh7Uj8_";

describe("the link to a project", () => {
  test("has its id and nothing else, and is read again", () => {
    expect(projectLink(id)).toBe(`whaleshark://project/${id}`);
    expect(linkedProject(projectLink(id))).toBe(id);
    expect(linkedProject(projectLink(id) + "/")).toBe(id);
    expect(linkedProject(projectLink(id.toLowerCase()))).toBe(id.toLowerCase());
  });

  test.each([
    "",
    id,
    "whaleshark://project/",
    "whaleshark://project",
    `whaleshark://project/${id}x`,
    `whaleshark://project/${id.slice(1)}`,
    `whaleshark://project/${id}//`,
    `whaleshark://project/${id}/threads`,
    `whaleshark://project/${id}?a=1`,
    `whaleshark://project/${id}#a`,
    `whaleshark://project/${id}\n`,
    ` whaleshark://project/${id}`,
    `whaleshark://project//${id}`,
    `whaleshark:project/${id}`,
    `whaleshark://thread/${id}`,
    `whaleshark://Project/${id}`,
    `WhaleShark://project/${id}`,
    `https://project/${id}`,
  ])("is not %j", (text) => {
    expect(linkedProject(text)).toBeNull();
  });

  const inText = (text: string) => projectPieces(text).filter(({ project }) => project !== null);

  test.each(["", " and more", ".", "), and", "，", ">"])("ends in a text before %j", (rest) => {
    const link = projectLink(id);
    expect(inText(link + rest)).toEqual([{ text: link, project: id }]);
    expect(inText(link + "/" + rest)).toEqual([{ text: link + "/", project: id }]);
    expect(lengthAfterScheme(`(${link}${rest}`, 12)).toBe(link.length - 11);
  });

  test.each(["x", "/x", "//", "?a", "#a", ".a", "é"])("is no link before %j", (rest) => {
    expect(inText(projectLink(id) + rest)).toEqual([]);
    expect(lengthAfterScheme(projectLink(id) + rest, 11)).toBe(0);
  });

  test("is found in a text that is no Markdown", () => {
    const link = projectLink(id);
    expect(projectPieces(`See ${link}, or (${link}/).`)).toEqual([
      { text: "See ", project: null },
      { text: link, project: id },
      { text: ", or (", project: null },
      { text: link + "/", project: id },
      { text: ").", project: null },
    ]);
    for (const text of ["", "Nothing here", `x${link}`, `${link}/a`, `${link.toUpperCase()}`])
      expect(inText(text)).toEqual([]);
  });
});
