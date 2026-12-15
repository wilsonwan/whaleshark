import { iconTypes, type IconType } from "@whaleshark/protocol";

export interface IconImage {
  type: IconType;
  /** Undefined when an SVG does not say, or when the size lies past the bytes given. */
  size?: { width: number; height: number };
}

const pngSignature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** Tells an image by its first bytes, never by its name. Undefined for anything else. */
export function iconImage(head: Buffer): IconImage | undefined {
  if (head.subarray(0, 8).equals(pngSignature)) return { type: "image/png", ...pngSize(head) };
  if (head.length > 3 && head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) {
    return { type: "image/jpeg", ...jpegSize(head) };
  }
  if (ascii(head, 0, 4) === "RIFF" && ascii(head, 8, 12) === "WEBP") {
    return { type: "image/webp", ...webpSize(head) };
  }
  if (head.length >= 22 && head.readUInt32LE(0) === 0x00010000 && head.readUInt16LE(4) > 0) {
    return { type: "image/x-icon", ...icoSize(head) };
  }
  return svg(head);
}

export function isIconType(type: string): type is IconType {
  return iconTypes.some((known) => known === type);
}

function ascii(bytes: Buffer, start: number, end: number): string {
  return bytes.toString("latin1", start, end);
}

function pngSize(head: Buffer) {
  if (head.length < 24) return {};
  return { size: { width: head.readUInt32BE(16), height: head.readUInt32BE(20) } };
}

const jpegFrames = new Set([
  0xc0, 0xc1, 0xc2, 0xc3, 0xc5, 0xc6, 0xc7, 0xc9, 0xca, 0xcb, 0xcd, 0xce, 0xcf,
]);

function jpegSize(head: Buffer) {
  let at = 2;
  while (at + 9 <= head.length && head[at] === 0xff) {
    const marker = head[at + 1]!;
    if (marker === 0xff) {
      at++;
      continue;
    }
    if (jpegFrames.has(marker)) {
      return { size: { width: head.readUInt16BE(at + 7), height: head.readUInt16BE(at + 5) } };
    }
    at += 2 + head.readUInt16BE(at + 2);
  }
  return {};
}

function webpSize(head: Buffer) {
  if (head.length < 30) return {};
  switch (ascii(head, 12, 16)) {
    case "VP8X":
      return { size: { width: head.readUIntLE(24, 3) + 1, height: head.readUIntLE(27, 3) + 1 } };
    case "VP8L": {
      const bits = head.readUInt32LE(21);
      return { size: { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 } };
    }
    case "VP8 ":
      return {
        size: { width: head.readUInt16LE(26) & 0x3fff, height: head.readUInt16LE(28) & 0x3fff },
      };
    default:
      return {};
  }
}

function icoSize(head: Buffer) {
  let best = { width: 0, height: 0 };
  for (let entry = 0; entry < head.readUInt16LE(4); entry++) {
    const at = 6 + entry * 16;
    if (at + 16 > head.length) break;
    // In an ICO file, 0 stands for 256.
    const width = head[at] || 256;
    const height = head[at + 1] || 256;
    if (width > best.width) best = { width, height };
  }
  return { size: best };
}

const beforeSvg = /^﻿?(?:\s+|<\?[^>]*\?>|<!--[\s\S]*?-->|<!DOCTYPE[^>[]*(?:\[[^\]]*\])?\s*>)*/i;

function svg(head: Buffer): IconImage | undefined {
  const text = head.toString("utf8");
  const rest = text.slice(beforeSvg.exec(text)?.[0].length ?? 0);
  const tag = /^<svg(?=[\s>])(?:[^>"']|"[^"]*"|'[^']*')*>/i.exec(rest)?.[0];
  if (tag === undefined) return undefined;
  const attribute = (name: string) =>
    new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag)?.[1];
  const box = attribute("viewBox")
    ?.trim()
    .split(/[\s,]+/)
    .map(Number);
  const length = (name: string) => {
    const value = attribute(name);
    return value !== undefined && /^\s*[\d.]+(?:px)?\s*$/.test(value) ? parseFloat(value) : NaN;
  };
  const [width, height] =
    box?.length === 4 ? [box[2]!, box[3]!] : [length("width"), length("height")];
  return {
    type: "image/svg+xml",
    ...(width > 0 && height > 0 && { size: { width, height } }),
  };
}
