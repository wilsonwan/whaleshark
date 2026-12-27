import { describe } from "vite-plus/test";
import { testBusyVisitors } from "./test-busy-visitors.ts";

describe("the real program and busy visitors", () => {
  testBusyVisitors([0, 120]);
});
