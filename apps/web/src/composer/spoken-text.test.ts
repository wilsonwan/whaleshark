import { expect, test } from "vite-plus/test";
import { SpokenText } from "./spoken-text";

const at = (start: number, end = start) => ({ start, end });
const fits = () => true;

test("repeated words typed before speech stay separate from its revision and cancellation", () => {
  const words = new SpokenText("", at(0));
  words.write(0, "hello", false, fits);
  words.edit("hello hello", at(6));
  words.selection = at(0, 5);
  words.write(0, "world", true, fits);
  expect(words.text).toBe("hello world");
  expect(words.selection).toEqual(at(0, 5));
  words.cancel();
  expect(words.text).toBe("hello ");
});

test("a changed selection can displace earlier speech without restoring it on cancel", () => {
  const words = new SpokenText("old name\nnext", at(0, 3));
  words.write(0, "wrong", false, fits);
  words.selection = at(0, 10);
  words.write(1, "chosen", false, fits);
  words.write(1, "ready", true, fits);
  expect(words.text).toBe("ready\nnext");
  words.cancel();
  expect(words.text).toBe("old name\nnext");
});

test("cancelling after a letter correction keeps the whole corrected word", () => {
  const words = new SpokenText("Keep", at(4));
  words.write(0, "the moblie layout", false, fits);
  words.edit("Keep the mobile layout", at(15));
  expect(words.write(0, "the phone layout", true, fits)).toBeUndefined();
  words.selection = at(22);
  words.write(1, "!", false, fits);
  expect(words.text).toBe("Keep the mobile layout!");
  words.cancel();
  expect(words.text).toBe("Keep mobile");
  expect(words.selection).toEqual(at(11));
});

test("an undo or deletion between pieces prevents a late revision from bringing words back", () => {
  const words = new SpokenText("A\nB", at(2));
  words.write(0, "first", false, fits);
  words.edit("A\nB", at(2));
  words.write(0, "late", true, fits);
  words.write(0, "repeat", false, fits);
  words.write(1, "next", false, fits);
  expect(words.text).toBe("A\nnext B");
  words.cancel();
  expect(words.text).toBe("A\nB");
});

test("a selection through an emoji preserves both neighbouring characters", () => {
  const words = new SpokenText("🐋x🐋", at(1, 4));
  words.write(0, "hi", false, fits);
  expect(words.text).toBe("🐋 hi 🐋");
  words.cancel();
  expect(words.text).toBe("🐋x🐋");
});

test("one final edit preserves spacing, the moved selection and what the speech displaced", () => {
  const words = new SpokenText("Buy old today", at(4, 7));
  words.write(0, "four", false, fits);
  words.write(1, "no six", false, fits);
  words.selection = at(0, 3);
  expect(words.replaceAll("six", fits)).toBeDefined();
  expect(words.text).toBe("Buy six today");
  expect(words.selection).toEqual(at(0, 3));
  expect(words.replaceAll("seven", fits)).toBeUndefined();
  words.cancel();
  expect(words.text).toBe("Buy old today");
});

test("separate insertions and corrections inside a piece cannot be replaced as one", () => {
  const words = new SpokenText("and", at(0));
  words.write(0, "four", false, fits);
  words.selection = at(words.text.length);
  words.write(1, "six", false, fits);
  expect(words.replaceAll("six", fits)).toBeUndefined();
  expect(words.text).toBe("four and six");
  const edited = new SpokenText("", at(0));
  edited.write(0, "four no six", false, fits);
  edited.edit("four no seven", at(13));
  expect(edited.replaceAll("six", fits)).toBeUndefined();
  expect(edited.text).toBe("four no seven");
});
