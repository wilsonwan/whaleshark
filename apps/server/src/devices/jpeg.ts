import type { Photo } from "./platform.ts";

/*
 * A baseline JPEG file after ITU-T T.81, with the example tables of its Annex K, and with colours at
 * half the size in both directions. Node has nothing that makes one.
 */

const size = 8;
const area = size * size;

const lightSteps = [
  16, 11, 10, 16, 24, 40, 51, 61, 12, 12, 14, 19, 26, 58, 60, 55, 14, 13, 16, 24, 40, 57, 69, 56,
  14, 17, 22, 29, 51, 87, 80, 62, 18, 22, 37, 56, 68, 109, 103, 77, 24, 35, 55, 64, 81, 104, 113,
  92, 49, 64, 78, 87, 103, 121, 120, 101, 72, 92, 95, 98, 112, 100, 103, 99,
];
const colourCorner = [17, 18, 24, 47, 18, 21, 26, 66, 24, 26, 56, 99, 47, 66, 99, 99];
const colourSteps = Array.from({ length: area }, (_, at) => {
  const [x, y] = [at % size, Math.floor(at / size)];
  return x < 4 && y < 4 ? colourCorner[y * 4 + x]! : 99;
});

/** For each place in the file, the place in the block. */
const zigzag = Array.from({ length: area }, (_, at) => at).sort((a, b) => {
  const [ax, ay, bx, by] = [a % size, a >> 3, b % size, b >> 3];
  const diagonal = ax + ay;
  if (diagonal !== bx + by) return diagonal - bx - by;
  return diagonal % 2 ? ay - by : ax - bx;
});

interface Codes {
  /** How many codes have 1 bit, 2 bits and so on. */
  counts: number[];
  values: number[];
  lengths: Uint8Array;
  codes: Uint16Array;
}

function codesOf(counts: number[], written: string): Codes {
  const values = [...Buffer.from(written.replace(/\s/g, ""), "hex")];
  const lengths = new Uint8Array(256);
  const codes = new Uint16Array(256);
  let code = 0;
  let at = 0;
  for (const [index, count] of counts.entries()) {
    for (let each = 0; each < count; each++) {
      const value = values[at++]!;
      lengths[value] = index + 1;
      codes[value] = code++;
    }
    code <<= 1;
  }
  return { counts, values, lengths, codes };
}

const firstValues = "000102030405060708090a0b";
const lightFirst = codesOf([0, 1, 5, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0], firstValues);
const colourFirst = codesOf([0, 3, 1, 1, 1, 1, 1, 1, 1, 1, 1, 0, 0, 0, 0, 0], firstValues);
const lightRest = codesOf(
  [0, 2, 1, 3, 3, 2, 4, 3, 5, 5, 4, 4, 0, 0, 1, 125],
  `0102 03 000411 051221 3141 06135161 072271 14328191a1 082342b1c1 1552d1f0 24336272 82
   090a161718191a25262728292a3435363738393a434445464748494a535455565758595a636465666768696a
   737475767778797a838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9ba
   c2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae1e2e3e4e5e6e7e8e9eaf1f2f3f4f5f6f7f8f9fa`,
);
const colourRest = codesOf(
  [0, 2, 1, 2, 4, 4, 3, 4, 7, 5, 4, 4, 0, 1, 2, 119],
  `0001 02 0311 04052131 06124151 076171 13223281 08144291a1b1c1 09233352f0 156272d1 0a162434 e1 25f1
   1718191a262728292a35363738393a434445464748494a535455565758595a636465666768696a
   737475767778797a82838485868788898a92939495969798999aa2a3a4a5a6a7a8a9aab2b3b4b5b6b7b8b9ba
   c2c3c4c5c6c7c8c9cad2d3d4d5d6d7d8d9dae2e3e4e5e6e7e8e9eaf2f3f4f5f6f7f8f9fa`,
);

/** `waves[u * 8 + x]`: how much the sample at `x` counts for the frequency `u`. */
const waves = Float32Array.from({ length: area }, (_, at) => {
  const [u, x] = [at >> 3, at % size];
  return (u === 0 ? Math.SQRT1_2 : 1) * 0.5 * Math.cos(((2 * x + 1) * u * Math.PI) / 16);
});

const halfway = new Float32Array(area);
const found = new Float32Array(area);

function transform(samples: Float32Array): Float32Array {
  for (let y = 0; y < size; y++)
    for (let u = 0; u < size; u++) {
      let sum = 0;
      for (let x = 0; x < size; x++) sum += samples[y * size + x]! * waves[u * size + x]!;
      halfway[y * size + u] = sum;
    }
  for (let v = 0; v < size; v++)
    for (let u = 0; u < size; u++) {
      let sum = 0;
      for (let y = 0; y < size; y++) sum += halfway[y * size + u]! * waves[v * size + y]!;
      found[v * size + u] = sum;
    }
  return found;
}

class Bits {
  #bytes = Buffer.allocUnsafe(1 << 16);
  #length = 0;
  #held = 0;
  #count = 0;

  bytes(bytes: Iterable<number>): void {
    for (const byte of bytes) this.#byte(byte);
  }

  #byte(byte: number): void {
    if (this.#length === this.#bytes.length)
      this.#bytes = Buffer.concat([this.#bytes, Buffer.allocUnsafe(this.#length)]);
    this.#bytes[this.#length++] = byte;
  }

  add(value: number, count: number): void {
    this.#held = (this.#held << count) | value;
    this.#count += count;
    while (this.#count >= 8) {
      this.#count -= 8;
      const byte = (this.#held >> this.#count) & 0xff;
      this.#byte(byte);
      if (byte === 0xff) this.#byte(0);
    }
    this.#held &= (1 << this.#count) - 1;
  }

  end(): Buffer {
    if (this.#count) this.add((1 << (8 - this.#count)) - 1, 8 - this.#count);
    this.bytes([0xff, 0xd9]);
    return this.#bytes.subarray(0, this.#length);
  }
}

/** One of the three parts of the picture, with the edge repeated up to whole blocks. */
interface Plane {
  samples: Float32Array;
  width: number;
}

function planesOf({ pixels, width, height }: Photo, wide: number, high: number): Plane[] {
  const light = new Float32Array(wide * high);
  const [halfWide, halfHigh] = [wide / 2, high / 2];
  const blue = new Float32Array(halfWide * halfHigh);
  const red = new Float32Array(halfWide * halfHigh);
  for (let y = 0; y < high; y++) {
    const row = Math.min(y, height - 1) * width;
    for (let x = 0; x < wide; x++) {
      const at = (row + Math.min(x, width - 1)) * 4;
      const [r, g, b] = [pixels[at]!, pixels[at + 1]!, pixels[at + 2]!];
      light[y * wide + x] = 0.299 * r + 0.587 * g + 0.114 * b - 128;
      const half = (y >> 1) * halfWide + (x >> 1);
      blue[half]! += (-0.168736 * r - 0.331264 * g + 0.5 * b) / 4;
      red[half]! += (0.5 * r - 0.418688 * g - 0.081312 * b) / 4;
    }
  }
  return [
    { samples: light, width: wide },
    { samples: blue, width: halfWide },
    { samples: red, width: halfWide },
  ];
}

const word = (value: number) => [value >> 8, value & 0xff];
const part = (marker: number, bytes: number[]) => [
  0xff,
  marker,
  ...word(bytes.length + 2),
  ...bytes,
];

/** `quality` is from 1 to 100 as in other programs. */
export function encodeJpeg(photo: Photo, quality: number): Buffer {
  const { width, height } = photo;
  const scale = quality < 50 ? 5000 / quality : 200 - 2 * quality;
  const scaled = (steps: number[]) =>
    steps.map((step) => Math.min(255, Math.max(1, Math.floor((step * scale + 50) / 100))));
  const steps = [scaled(lightSteps), scaled(colourSteps)];
  const bits = new Bits();
  bits.bytes([0xff, 0xd8]);
  bits.bytes(part(0xe0, [...Buffer.from("JFIF\0"), 1, 1, 0, 0, 1, 0, 1, 0, 0]));
  for (const [id, table] of steps.entries())
    bits.bytes(part(0xdb, [id, ...zigzag.map((at) => table[at]!)]));
  bits.bytes(
    part(0xc0, [8, ...word(height), ...word(width), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]),
  );
  const tables: [number, Codes][] = [
    [0x00, lightFirst],
    [0x10, lightRest],
    [0x01, colourFirst],
    [0x11, colourRest],
  ];
  for (const [id, { counts, values }] of tables) bits.bytes(part(0xc4, [id, ...counts, ...values]));
  bits.bytes(part(0xda, [3, 1, 0x00, 2, 0x11, 3, 0x11, 0, 63, 0]));

  const last = [0, 0, 0];
  const samples = new Float32Array(area);
  const addNumber = (value: number, bitCount: number) =>
    bits.add(value < 0 ? value + (1 << bitCount) - 1 : value, bitCount);
  const bitsFor = (value: number) => 32 - Math.clz32(Math.abs(value));
  const addCode = ({ codes, lengths }: Codes, value: number) =>
    bits.add(codes[value]!, lengths[value]!);

  const block = (plane: Plane, which: number, left: number, top: number) => {
    for (let y = 0; y < size; y++) {
      const from = (top + y) * plane.width + left;
      for (let x = 0; x < size; x++) samples[y * size + x] = plane.samples[from + x]!;
    }
    const values = transform(samples);
    const table = steps[which ? 1 : 0]!;
    const first = Math.round(values[0]! / table[0]!);
    const change = first - last[which]!;
    last[which] = first;
    addCode(which ? colourFirst : lightFirst, bitsFor(change));
    if (change) addNumber(change, bitsFor(change));
    const rest = which ? colourRest : lightRest;
    let zeros = 0;
    for (let at = 1; at < area; at++) {
      const place = zigzag[at]!;
      const value = Math.round(values[place]! / table[place]!);
      if (!value) {
        zeros++;
        continue;
      }
      for (; zeros > 15; zeros -= 16) addCode(rest, 0xf0);
      const count = bitsFor(value);
      addCode(rest, (zeros << 4) | count);
      addNumber(value, count);
      zeros = 0;
    }
    if (zeros) addCode(rest, 0);
  };

  const [wide, high] = [Math.ceil(width / 16) * 16, Math.ceil(height / 16) * 16];
  const [light, blue, red] = planesOf(photo, wide, high) as [Plane, Plane, Plane];
  for (let y = 0; y < high; y += 16)
    for (let x = 0; x < wide; x += 16) {
      for (const [right, down] of [
        [0, 0],
        [8, 0],
        [0, 8],
        [8, 8],
      ] as const)
        block(light, 0, x + right, y + down);
      block(blue, 1, x / 2, y / 2);
      block(red, 2, x / 2, y / 2);
    }
  return bits.end();
}

/** Makes a picture smaller so that its longer side has at most `longest` pixels. */
export function shrink(photo: Photo, longest: number): Photo {
  const factor = Math.max(photo.width, photo.height) / longest;
  if (factor <= 1) return photo;
  const width = Math.max(1, Math.round(photo.width / factor));
  const height = Math.max(1, Math.round(photo.height / factor));
  const pixels = new Uint8Array(width * height * 4);
  const edge = (at: number, small: number, large: number) => Math.floor((at * large) / small);
  for (let y = 0; y < height; y++) {
    const [top, bottom] = [edge(y, height, photo.height), edge(y + 1, height, photo.height)];
    for (let x = 0; x < width; x++) {
      const [left, right] = [edge(x, width, photo.width), edge(x + 1, width, photo.width)];
      let [r, g, b] = [0, 0, 0];
      for (let row = top; row < bottom; row++)
        for (
          let at = (row * photo.width + left) * 4, end = at + (right - left) * 4;
          at < end;
          at += 4
        ) {
          r += photo.pixels[at]!;
          g += photo.pixels[at + 1]!;
          b += photo.pixels[at + 2]!;
        }
      const count = (bottom - top) * (right - left);
      const to = (y * width + x) * 4;
      pixels[to] = r / count;
      pixels[to + 1] = g / count;
      pixels[to + 2] = b / count;
      pixels[to + 3] = 255;
    }
  }
  return { width, height, pixels };
}

export const pictureLength = 1024;
export function agentPicture(photo: Photo) {
  const small = shrink(photo, pictureLength);
  return { width: small.width, height: small.height, jpeg: encodeJpeg(small, 70) };
}
