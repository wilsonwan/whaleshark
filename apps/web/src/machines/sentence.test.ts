import { expect, test } from "vite-plus/test";
import { nameInSentence } from "./sentence";

test("the local machine is this computer, and any other keeps its own name", () => {
  expect(nameInSentence({ id: "local", name: "This computer" })).toBe("this computer");
  expect(nameInSentence({ id: "local", name: "some-host" })).toBe("this computer");
  expect(nameInSentence({ id: "000000000001", name: "Forge" })).toBe("Forge");
});
