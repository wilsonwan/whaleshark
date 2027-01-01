import { expect, test, vi } from "vite-plus/test";
import { markedPicture } from "./marked-picture";

test("a browser picture crops around the element and keeps the pin at the pressed pixel", async () => {
  Object.defineProperty(HTMLImageElement.prototype, "decode", {
    configurable: true,
    value: async () => {},
  });
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(800);
  vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(600);
  const drawImage = vi.fn();
  const roundRect = vi.fn();
  const fillText = vi.fn();
  const context = {
    canvas: { width: 328, height: 278 },
    fillRect: vi.fn(),
    drawImage,
    beginPath: vi.fn(),
    roundRect,
    fill: vi.fn(),
    stroke: vi.fn(),
    fillText,
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) =>
    done(new Blob(["picture"], { type: "image/jpeg" })),
  );
  const file = await markedPicture(
    { frame: "data:image/jpeg;base64,AAAA", x: 0.375, y: 0.375 },
    2,
    { x: 0.25, y: 0.25, width: 0.25, height: 0.25 },
  );
  expect(file.name).toBe("note-2.jpg");
  expect(drawImage).toHaveBeenCalledWith(
    expect.any(HTMLImageElement),
    136,
    86,
    328,
    278,
    0,
    0,
    328,
    278,
  );
  expect(roundRect).toHaveBeenCalledWith(164, 113, 26, 26, [13, 13, 13, 0]);
  expect(fillText).toHaveBeenCalledWith("2", 177, 126);
});

test("a page note fits the entire viewport and inks each retained element, box and stroke", async () => {
  Object.defineProperty(HTMLImageElement.prototype, "decode", {
    configurable: true,
    value: async () => {},
  });
  vi.spyOn(HTMLImageElement.prototype, "naturalWidth", "get").mockReturnValue(2400);
  vi.spyOn(HTMLImageElement.prototype, "naturalHeight", "get").mockReturnValue(1200);
  const context = {
    fillRect: vi.fn(),
    drawImage: vi.fn(),
    strokeRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    fillText: vi.fn(),
  };
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(
    context as unknown as CanvasRenderingContext2D,
  );
  vi.spyOn(HTMLCanvasElement.prototype, "toBlob").mockImplementation((done) =>
    done(new Blob(["ink"], { type: "image/jpeg" })),
  );
  const box = { x: 0.125, y: 0.25, width: 0.125, height: 0.25 };
  const file = await markedPicture(
    {
      frame: "data:image/jpeg;base64,AAAA",
      x: 0,
      y: 0,
      page: {
        elements: [box, { ...box, x: 1, width: 0 }, { ...box, x: 0.75 }],
        regions: [{ ...box, x: 0.5 }],
        drawings: [
          [
            { x: 0.5, y: 0.75 },
            { x: 1, y: 1 },
          ],
        ],
      },
    },
    1,
  );
  expect(file.type).toBe("image/jpeg");
  expect(context.drawImage).toHaveBeenCalledExactlyOnceWith(
    expect.any(HTMLImageElement),
    0,
    0,
    2400,
    1200,
    0,
    0,
    1600,
    800,
  );
  expect(context.strokeRect.mock.calls).toEqual([
    [200, 200, 200, 200],
    [1200, 200, 200, 200],
    [800, 200, 200, 200],
  ]);
  expect(context.fillText.mock.calls.map((call) => call[0])).toEqual(["1", "3"]);
  expect(context.moveTo).toHaveBeenCalledWith(800, 600);
  expect(context.lineTo).toHaveBeenLastCalledWith(1600, 800);
  expect(context.stroke).toHaveBeenCalledOnce();
});
