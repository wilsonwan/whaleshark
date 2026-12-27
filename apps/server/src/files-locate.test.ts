import { describe, expect, test } from "vite-plus/test";
import { locate } from "./files-locate.ts";

const root = "/work/shop";
const paths = ["README.md", "src/index.ts", "src/pay/index.ts", "src/pay/client.ts", "docs/a b.md"];
const one = (name: string, from = root) => locate(paths, [name], from)[0];

describe("the file that a name means", () => {
  test("is the one at that path, also with ./ before it or written in full", () => {
    expect(one("src/pay/client.ts")).toBe("src/pay/client.ts");
    expect(one("./src/pay/client.ts")).toBe("src/pay/client.ts");
    expect(one("src/pay/../index.ts")).toBe("src/index.ts");
    expect(one("/work/shop/src/index.ts")).toBe("src/index.ts");
    expect(one("docs/a b.md")).toBe("docs/a b.md");
    expect(one("src\\pay\\client.ts")).toBe("src/pay/client.ts");
    expect(one("C:\\shop\\src\\index.ts", "C:\\shop")).toBe("src/index.ts");
  });

  test("is the only one whose path ends so", () => {
    expect(one("client.ts")).toBe("src/pay/client.ts");
    expect(one("pay/index.ts")).toBe("src/pay/index.ts");
  });

  test("is none when no file or several files end so, for a folder, and outside the root", () => {
    expect(one("index.ts")).toBeNull();
    expect(one("lient.ts")).toBeNull();
    expect(one("Client.ts")).toBeNull();
    expect(one("src/pay")).toBeNull();
    expect(one("src/pay/")).toBeNull();
    expect(one("/work/shopping/src/index.ts")).toBeNull();
    expect(one("../shop/README.md")).toBeNull();
    expect(one("/etc/hosts")).toBeNull();
    expect(one(".")).toBeNull();
  });

  test("is the one that another name says in full when several end so", () => {
    expect(locate(paths, ["index.ts", "src/pay/index.ts"], root)).toEqual([
      "src/pay/index.ts",
      "src/pay/index.ts",
    ]);
    expect(locate(paths, ["index.ts", "src/pay/index.ts", "src/index.ts"], root)[0]).toBeNull();
  });
});

test("an incomplete listing resolves only exact paths", () => {
  expect(locate(["a/z.ts"], ["z.ts", "a/z.ts"], root, false)).toEqual([null, "a/z.ts"]);
});
