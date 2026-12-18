import { execFileSync } from "node:child_process";

export const sourcePicture = "assets/app-icon.png";
export const desktopIcon = { path: "apps/desktop/assets/icon.png", size: 512 };
export const favicon = { path: "apps/web/src/favicon.png", size: 64 };

/** Android shows the middle 72 of the 108 units of a launcher layer. The rest appears as it moves. */
const android = { layer: 108, picture: 70, pixelsPerUnit: 4 };
export const androidLayer = {
  path: "apps/android/app/src/main/res/drawable-nodpi/ic_launcher_picture.webp",
  size: android.layer * android.pixelsPerUnit,
};

const cornerShare = 0.22;
const drawnLarger = 4;

// A PNG palette holds 256 colours, each with its own alpha: 215, and 4 for each of 9 edge alphas.
const pictureColours = 215;
const edgeColours = 4;
const alphaLevels = 11;

function roundedPng(size: number) {
  const square = `${size}x${size}`;
  const drawn = size * drawnLarger;
  const corner = Math.round(drawn * cornerShare);
  const quantized = (colours: number) => [
    ["(", sourcePicture, "-alpha", "off", "-filter", "Lanczos", "-resize", square],
    ["+dither", "-colors", `${colours}`, ")"],
  ];
  return [
    ["(", "-size", `${drawn}x${drawn}`, "xc:black", "-fill", "white"],
    ["-draw", `roundrectangle 0,0 ${drawn - 1},${drawn - 1} ${corner},${corner}`],
    ["-resize", square, "+dither", "-posterize", `${alphaLevels}`, "-write", "mpr:mask", ")"],
    ["-delete", "0"],
    ...quantized(edgeColours),
    ...quantized(pictureColours),
    ["(", "mpr:mask", "-threshold", "99%", ")", "-composite"],
    ["mpr:mask", "-alpha", "off", "-compose", "CopyOpacity", "-composite"],
    ["-background", "rgba(0,0,0,0)", "-alpha", "background", "-strip"],
    ["-define", "png:compression-level=9", "-define", "png:compression-filter=0"],
    ["-define", "png:exclude-chunks=date,time"],
  ].flat();
}

function launcherLayer(size: number) {
  const scale = `%[fx:${android.picture * android.pixelsPerUnit}/w]`;
  const middle = size / 2;
  return [
    [sourcePicture, "-alpha", "off", "-virtual-pixel", "Edge", "-filter", "Lanczos"],
    ["-define", `distort:viewport=${size}x${size}+0+0`],
    ["-distort", "SRT", `%[fx:w/2],%[fx:h/2] ${scale} 0 ${middle},${middle}`, "+repage"],
    ["-strip", "-quality", "90", "-define", "webp:method=6", "-define", "webp:use-sharp-yuv=1"],
  ].flat();
}

export function writeAppIcons(root: string) {
  for (const [{ path, size }, steps] of [
    [desktopIcon, roundedPng],
    [favicon, roundedPng],
    [androidLayer, launcherLayer],
  ] as const) {
    execFileSync("magick", [...steps(size), path], { cwd: root, stdio: "inherit" });
    console.log(path);
  }
}
