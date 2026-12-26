import type { Mark } from "./reviews";

const maxSide = 1600;

/** The colours of a mark. A canvas does not read custom properties itself. */
function pinColours() {
  const probe = document.createElement("span");
  probe.style.color = "var(--mark-fg)";
  probe.style.backgroundColor = "var(--mark)";
  document.body.append(probe);
  const { color, backgroundColor } = getComputedStyle(probe);
  const colours = { text: color, fill: backgroundColor };
  probe.remove();
  return colours;
}

async function pictureAt(url: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = url;
  await image.decode();
  return image;
}

/** The picture that was marked, with the mark and its number on it. */
export async function markedPicture(
  { frame, x, y }: Mark,
  number: number,
  region?: { x: number; y: number; width: number; height: number },
): Promise<File> {
  const image = await pictureAt(frame);
  const w = image.naturalWidth,
    h = image.naturalHeight;
  const left = region ? Math.max(0, region.x * w - 64) : 0;
  const top = region ? Math.max(0, region.y * h - 64) : 0;
  const across = region ? Math.min(w, (region.x + region.width) * w + 64) - left : w;
  const down = region ? Math.min(h, (region.y + region.height) * h + 64) - top : h;
  const scale = Math.min(1, maxSide / Math.max(across, down));
  const canvas = document.createElement("canvas");
  const width = (canvas.width = Math.max(1, Math.round(across * scale)));
  const height = (canvas.height = Math.max(1, Math.round(down * scale)));
  const context = canvas.getContext("2d")!;
  context.fillStyle = "white";
  context.fillRect(0, 0, width, height);
  context.drawImage(image, left, top, across, down, 0, 0, width, height);
  drawPin(
    context,
    { x: ((x * w - left) * width) / across, y: ((y * h - top) * height) / down },
    number,
  );
  const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, "image/jpeg", 0.9));
  if (!blob) throw new Error("The canvas gave no picture");
  return new File([blob], `note-${number}.jpg`, { type: blob.type });
}

/** Its sharp corner is the place. It turns to stay inside the picture. */
function drawPin(
  context: CanvasRenderingContext2D,
  { x, y }: { x: number; y: number },
  number: number,
) {
  const { width, height } = context.canvas;
  const pin = pinColours();
  const size = Math.min(80, Math.max(26, Math.max(width, height) / 24));
  const round = size / 2;
  const isLeft = x + size > width;
  const isBelow = y - size < 0;
  const left = isLeft ? x - size : x;
  const top = isBelow ? y : y - size;
  const corners = [
    isBelow && !isLeft ? 0 : round,
    isBelow && isLeft ? 0 : round,
    !isBelow && isLeft ? 0 : round,
    !isBelow && !isLeft ? 0 : round,
  ];
  context.beginPath();
  context.roundRect(left, top, size, size, corners);
  context.fillStyle = pin.fill;
  context.fill();
  context.lineWidth = Math.max(2, size / 14);
  context.strokeStyle = "white";
  context.stroke();
  context.fillStyle = pin.text;
  context.font = `700 ${Math.round(size * 0.55)}px sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(String(number), left + round, top + round);
}
