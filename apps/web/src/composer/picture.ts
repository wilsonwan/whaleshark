/** Distributes the remaining bytes evenly after keeping smaller pictures at their original size. */
export function pictureBudget(sizes: number[], remaining: number, limit: number) {
  sizes.sort((a, b) => a - b);
  for (const [index, size] of sizes.entries()) {
    const share = Math.floor(remaining / (sizes.length - index));
    if (size > share) return Math.min(share, limit);
    remaining -= size;
  }
  return limit;
}

async function still(file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  if (bytes[0] === 0xff && bytes[1] === 0xd8) return true;
  const view = new DataView(bytes.buffer);
  if (bytes.length >= 8 && view.getUint32(0) === 0x89504e47) {
    for (let i = 8; i + 12 <= bytes.length; i += 12 + view.getUint32(i)) {
      const type = view.getUint32(i + 4);
      if (type === 0x6163544c) return false;
      if (type === 0x49444154) return true;
    }
  }
  if (bytes.length >= 21 && view.getUint32(8) === 0x57454250)
    return view.getUint32(12) !== 0x56503858 || (bytes[20]! & 2) === 0;
  if (bytes[0] === 71 && bytes[1] === 73 && bytes[2] === 70) {
    let frames = 0;
    let i = 13 + palette(bytes[10]!);
    while (i < bytes.length) {
      const marker = bytes[i++]!;
      if (marker === 59) return frames === 1;
      if (marker === 44) {
        if (++frames > 1) return false;
        i += 10 + palette(bytes[i + 8]!);
      } else if (marker === 33) i++;
      else return false;
      while (bytes[i]) i += bytes[i]! + 1;
      i++;
    }
  }
  return false;
}

function palette(flags: number) {
  return flags & 128 ? 6 << (flags & 7) : 0;
}

export async function smallerPicture(file: File, limit: number, signal: AbortSignal) {
  if (signal.aborted || !(await still(file)) || signal.aborted) return;
  const image = await createImageBitmap(file, { imageOrientation: "from-image" });
  try {
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (!context) return;
    let scale = Math.min(1, 4096 / Math.max(image.width, image.height));
    while (!signal.aborted && scale * Math.max(image.width, image.height) >= 1) {
      canvas.width = Math.max(1, Math.round(image.width * scale));
      canvas.height = Math.max(1, Math.round(image.height * scale));
      context.fillStyle = "white";
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(image, 0, 0, canvas.width, canvas.height);
      const copy = await new Promise<Blob | null>((done) =>
        canvas.toBlob(done, "image/jpeg", 0.88),
      );
      if (!copy) return;
      if (copy.size <= limit) return new File([copy], file.name, { type: copy.type });
      scale *= Math.min(0.8, Math.sqrt(limit / copy.size));
    }
    return;
  } finally {
    image.close();
  }
}
