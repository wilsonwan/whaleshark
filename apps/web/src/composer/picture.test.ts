import { expect, test, vi } from "vite-plus/test";
import { pictureBudget, smallerPicture } from "./picture";

test("small pictures leave their spare bytes to the rest of the selection", () => {
  expect(pictureBudget([9, 1, 10], 9, 10)).toBe(4);
  expect(pictureBudget([2, 1, 3], 6, 10)).toBe(10);
  expect(pictureBudget([20, 12], 50, 10)).toBe(10);
  expect(pictureBudget(Array<number>(30).fill(10), 100, 10)).toBe(3);
});

test("animation markers and cancellation prevent decoding a single frame", async () => {
  const decode = vi.fn();
  vi.stubGlobal("createImageBitmap", decode);
  const controller = new AbortController();
  try {
    for (const bytes of [
      [137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 8, 97, 99, 84, 76, 0, 0, 0, 0],
      [82, 73, 70, 70, 12, 0, 0, 0, 87, 69, 66, 80, 86, 80, 56, 88, 1, 0, 0, 0, 2],
      [71, 73, 70, 56, 57, 97, 1, 0, 1, 0, 0, 0, 0, 44, 0, 0, 0, 0, 1, 0, 1, 0, 0, 2, 0, 44],
    ]) {
      const file = new File([new Uint8Array(bytes)], "moving");
      expect(await smallerPicture(file, 1, controller.signal)).toBeUndefined();
    }
    controller.abort();
    const photo = new File([new Uint8Array([255, 216, 255])], "still.jpg");
    expect(await smallerPicture(photo, 1, controller.signal)).toBeUndefined();
    expect(decode).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
