import { expect, test } from "vite-plus/test";
import { Mp4Writer, unitsOf } from "./mp4.ts";
import { change, fullPicture, readMp4 } from "./test-mp4.ts";

const upright = { width: 576, height: 1280 };

function setup() {
  let file = Buffer.alloc(0);
  const writer = new Mp4Writer({
    append: (bytes) => (file = Buffer.concat([file, bytes])),
    writeAt: (offset, bytes) => file.set(bytes, offset),
  });
  const add = (bytes: Buffer, at: number, isFull = false, size = upright) =>
    writer.add({ bytes, isFull }, at, size);
  const end = (duration: number) => {
    expect(writer.end(duration)).toBe(file.length);
    return readMp4(file);
  };
  return { writer, add, end, length: () => file.length };
}

test("a file holds each picture at its time, and the last one stands until the end", () => {
  const { add, end } = setup();
  expect(add(change(), 0)).toBe(false);
  expect(add(fullPicture(), 40, true)).toBe(true);
  add(change(2), 16);
  add(change(3), 32);
  add(change(4), 32);
  add(fullPicture(5), 5_000, true);
  add(change(6), 5_016);
  const video = end(9_000);
  expect(video).toMatchObject({
    types: ["ftyp", "mdat", "moov"],
    duration: 9_000,
    ...upright,
    settings: "0142c01fffe100056742c01f0101000368ce01",
  });
  expect(video.pictures.map(({ at, lasts, isFull }) => [at, lasts, isFull])).toEqual([
    [0, 16, true],
    [16, 16, false],
    [32, 1, false],
    [33, 4_967, false],
    [5_000, 16, true],
    [5_016, 3_984, false],
  ]);
  expect(video.pictures.slice(3, 5).map(({ units }) => units)).toEqual([
    ["419a04"],
    ["6742c01f05", "68ce05", "658805"],
  ]);
});

test("a screen that turns keeps the first size, and brings its settings with it", () => {
  const { add, end } = setup();
  add(fullPicture(1), 0, true);
  add(fullPicture(2), 1_000, true, { width: 1280, height: 576 });
  const video = end(2_000);
  expect(video).toMatchObject(upright);
  expect(video.pictures[1]!.units[0]).toBe("6742c01f02");
});

test("the high profile says how its colours are", () => {
  const { add, end } = setup();
  add(Buffer.from("0000016764001f010000000168ce01000001658801", "hex"), 0, true);
  expect(end(1).settings).toMatch(/68ce01fdf8f800$/);
});

test("the file never gets longer than was said", () => {
  const { writer, add, end, length } = setup();
  let said = 0;
  for (let index = 0; index < 500; index++) {
    const bytes = index % 9 ? change(index % 200) : fullPicture(1);
    said = writer.lengthWith(bytes.length);
    add(bytes, index * index, index % 9 === 0);
  }
  end(500 ** 2);
  expect(length()).toBeLessThanOrEqual(said);
});

test("the units of a stream are found with short and long marks and without the zeros between", () => {
  const stream = Buffer.from("00000001670100000000016802000001650000030100", "hex");
  expect(unitsOf(stream).map((unit) => unit.toString("hex"))).toEqual([
    "6701",
    "6802",
    "6500000301",
  ]);
});
