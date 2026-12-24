import { expect, test } from "vite-plus/test";
import {
  decodeDeviceAnswer,
  decodeDeviceFrame,
  DevicePictures,
  encodeDeviceAnswer,
  encodeDevicePicture,
  encodeDeviceSize,
} from "./devices.ts";

const bytes = Uint8Array.from({ length: 25 }, (_, index) => index);
const full = { isFull: true, isImage: false, time: 1234 };

test("a picture cut into pieces comes back whole, with its head", () => {
  const pieces = encodeDevicePicture({ ...full, bytes }, 10);
  expect(pieces).toHaveLength(3);
  const pictures = new DevicePictures();
  expect(pictures.receive(encodeDeviceSize(576, 1280))).toEqual({ width: 576, height: 1280 });
  expect(pictures.receive(pieces[0]!)).toBeUndefined();
  expect(pictures.receive(Uint8Array.of(99, 1, 2))).toBeUndefined();
  expect(pictures.receive(pieces[1]!)).toBeUndefined();
  expect(pictures.receive(pieces[2]!)).toEqual({ ...full, bytes });
  const image = { isFull: true, isImage: true, time: 5, bytes };
  expect(pictures.receive(encodeDevicePicture(image, 100)[0]!)).toEqual(image);
});

test("pieces that do not follow from each other are refused", () => {
  const [head, more] = encodeDevicePicture({ ...full, bytes }, 20) as [Uint8Array, Uint8Array];
  expect(() => new DevicePictures().receive(more)).toThrow("without its picture");
  const inside = new DevicePictures();
  inside.receive(head);
  expect(() => inside.receive(head)).toThrow("inside another");
  const tooMany = new DevicePictures();
  tooMany.receive(head);
  expect(() => tooMany.receive(Uint8Array.of(3, ...bytes))).toThrow("without its picture");
});

test("frames that are cut or say more than they hold are skipped", () => {
  const [head] = encodeDevicePicture({ ...full, bytes }, 100) as [Uint8Array];
  expect(decodeDeviceFrame(head.subarray(0, 10))).toBeUndefined();
  const larger = Uint8Array.from(head);
  larger.fill(0xff, 6, 10);
  expect(decodeDeviceFrame(larger)).toBeUndefined();
  expect(decodeDeviceFrame(encodeDeviceSize(0, 1280))).toBeUndefined();
  expect(decodeDeviceFrame(new Uint8Array(0))).toBeUndefined();
  expect(() => encodeDevicePicture({ ...full, bytes: new Uint8Array(0) }, 10)).toThrow(RangeError);
});

test("a confirmation counts modulo 2^32", () => {
  expect(
    decodeDeviceAnswer(encodeDeviceAnswer({ type: "confirm", received: 2 ** 32 + 7 })),
  ).toEqual({ type: "confirm", received: 7 });
  expect(decodeDeviceAnswer(encodeDeviceAnswer({ type: "renew" }))).toEqual({ type: "renew" });
  expect(decodeDeviceAnswer(Uint8Array.of(1, 2))).toBeUndefined();
  expect(decodeDeviceAnswer(Uint8Array.of(9))).toBeUndefined();
});
