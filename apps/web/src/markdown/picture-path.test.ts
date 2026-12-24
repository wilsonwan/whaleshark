import { expect, test } from "vite-plus/test";
import { picturePath } from "./picture-path";

test("the address of a picture file on the computer gives its path", () => {
  for (const [address, path] of [
    ["out/map.png", "out/map.png"],
    ["./out//./map.PNG", "out/map.PNG"],
    ["a%20b/%C3%BC.webp", "a b/ü.webp"],
    ["/home/mia/map.jpg", "/home/mia/map.jpg"],
    ["file:///home/mia/map.jpeg", "/home/mia/map.jpeg"],
    ["file:///C:/work/map.gif", "C:/work/map.gif"],
    ["out/map.svg", "out/map.svg"],
    ["100%.png", "100%.png"],
    ["%FF.png", "%FF.png"],
  ])
    expect(picturePath(address!)).toBe(path);
});

test("every other address gives none", () => {
  for (const address of [
    "https://example.com/map.png",
    "HTTP://example.com/map.png",
    "//example.com/map.png",
    "file://example.com/map.png",
    "data:image/png;base64,AAAA",
    "../map.png",
    "out/%2E%2E/map.png",
    "out/%00map.png",
    "notes.txt",
    ".png",
    "",
  ])
    expect(picturePath(address)).toBeNull();
});
