import { dataUrl, ofProject, readBytes, type FileOfProject } from "./library-read";

/** The side of a small picture, twice what a row draws. */
const side = 72;
const mostKept = 200;
const mostAtOnce = 2;

const kept = new Map<string, string>();
const failed = new Set<string>();
const waiting: (() => void)[] = [];
let reading = 0;

const keyOf = ({ mission, entry }: FileOfProject) => `${mission}/${entry.id}/${entry.version}`;

/** Resolves to whether a place is free for this one. It gives the place back with `next`. */
async function turn(signal: AbortSignal): Promise<boolean> {
  if (reading < mostAtOnce) {
    reading++;
    return true;
  }
  return new Promise((resolve) => {
    const go = () => {
      signal.removeEventListener("abort", leave);
      resolve(true);
    };
    const leave = () => {
      waiting.splice(waiting.indexOf(go), 1);
      resolve(false);
    };
    waiting.push(go);
    signal.addEventListener("abort", leave, { once: true });
  });
}

function next() {
  const go = waiting.shift();
  if (go) go();
  else reading--;
}

async function drawingOf(blob: Blob) {
  const image = new Image();
  image.src = await dataUrl(blob);
  await image.decode();
  return { drawn: image, width: image.naturalWidth || side, height: image.naturalHeight || side };
}

async function photoOf(blob: Blob) {
  const drawn = await createImageBitmap(blob);
  return { drawn, width: drawn.width, height: drawn.height };
}

async function shrink(file: FileOfProject, signal: AbortSignal): Promise<string> {
  const type = file.entry.mediaType ?? "";
  const isDrawing = type === "image/svg+xml";
  const blob = new Blob([await readBytes(ofProject(file), signal)], { type });
  const { drawn, width, height } = await (isDrawing ? drawingOf(blob) : photoOf(blob));
  const canvas = document.createElement("canvas");
  canvas.width = side;
  canvas.height = side;
  const context = canvas.getContext("2d")!;
  if (isDrawing) {
    context.fillStyle = "white";
    context.fillRect(0, 0, side, side);
  }
  const scale = isDrawing
    ? Math.min(side / width, side / height)
    : Math.max(side / width, side / height);
  const [wide, high] = [width * scale, height * scale];
  context.drawImage(drawn, (side - wide) / 2, (side - high) / 2, wide, high);
  if ("close" in drawn) drawn.close();
  return canvas.toDataURL("image/png");
}

/** The small picture of a file, when it was made already. */
export const keptPicture = (file: FileOfProject) => kept.get(keyOf(file));

/** Makes the small picture of a file. Undefined for one that cannot be read. */
export async function smallPicture(
  file: FileOfProject,
  signal: AbortSignal,
): Promise<string | undefined> {
  const key = keyOf(file);
  if (!(await turn(signal))) return undefined;
  try {
    const known = kept.get(key);
    if (known !== undefined || failed.has(key) || signal.aborted) return known;
    const connection = file.source.getConnection();
    try {
      const picture = await shrink(file, signal);
      kept.set(key, picture);
      if (kept.size > mostKept) kept.delete(kept.keys().next().value!);
      return picture;
    } catch {
      if (!signal.aborted && file.source.getConnection() === connection) failed.add(key);
      return undefined;
    }
  } finally {
    next();
  }
}
