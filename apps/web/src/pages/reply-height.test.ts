import { expect, test } from "vite-plus/test";
import { cutHeight, cutSlack, echoMs, isCut, ReplyHeight } from "./reply-height";

test("a page is cut only when more than the slack is left over", () => {
  const height = new ReplyHeight(240);
  height.measured(cutHeight + cutSlack, 0);
  expect(isCut(height.content)).toBe(false);
  expect(height.frame).toBe(520);
  height.measured(521, 1000);
  expect(isCut(height.content)).toBe(true);
  expect(height.frame).toBe(460);
  height.measured(300.4, 2000);
  expect(height.frame).toBe(301);
  height.measured(0, 3000);
  expect(height.frame).toBe(24);
});

test("a page that follows its own frame settles", () => {
  const height = new ReplyHeight(100);
  let now = 0;
  height.measured(110, now);
  let last = 0;
  for (let round = 0; round < 200; round++) {
    now += 20;
    if (last === height.frame) break;
    last = height.frame;
    height.measured(height.frame + 10, now);
  }
  const { frame } = height;
  expect(frame).toBeLessThan(200);
  expect(height.unsettled).toBe(true);
  height.rested(now + echoMs);
  const settled = height.frame;
  height.measured(settled + 10, now + echoMs + 20);
  expect(height.frame).toBe(settled);
  expect(height.unsettled).toBe(false);
});

test("a page that only animated takes its last height once it rests", () => {
  const height = new ReplyHeight(100);
  for (let step = 1; step <= 10; step++) height.measured(100 + step * 10, step * 20);
  expect(height.unsettled).toBe(true);
  height.rested(200 + echoMs);
  expect(height.frame).toBe(200);
  height.measured(300, 5000);
  expect(height.frame).toBe(300);
});

test("a page that changes now and then is always followed", () => {
  const height = new ReplyHeight(100);
  for (let step = 1; step <= 30; step++) {
    height.measured(100 + step, step * (echoMs + 1));
    expect(height.frame).toBe(100 + step);
  }
});
