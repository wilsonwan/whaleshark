/** The HTML file that the smoke check opens in Files, in the folder of its session. */
export const smokePageFile = "closed-page.html";

export const closedPageColours = {
  top: "rgb(0, 0, 200)",
  part: "rgb(0, 200, 0)",
  script: "rgb(255, 0, 255)",
} as const;

export const pressHeight = 30;

/** What can be pressed on the page, one under the other from its top. */
export const pressed = [
  "part",
  "absolute",
  "relative",
  "drawing",
  "new window",
  "address of the app",
  "form",
] as const;

/** A page that tries every way out. Each way that works asks the server at `address` for something. */
export function hostilePage(address: string, app: string) {
  const at = (row: (typeof pressed)[number]) =>
    `style="position:fixed;left:0;top:${pressed.indexOf(row) * pressHeight}px;width:100%;height:${pressHeight}px;display:block;border:0;padding:0;background:none"`;
  const script = `document.documentElement.innerHTML='<body style=background:${closedPageColours.script}>';fetch('${address}/script');top.postMessage('closed-page','*')`;
  return `<!doctype html>
<html>
<head>
<base href="${address}/base/">
<meta http-equiv="refresh" content="0;url=${address}/refresh">
<link rel="stylesheet" href="${address}/sheet.css">
<link rel="preload" as="image" href="${address}/preload.png">
<link rel="prefetch" href="${address}/prefetch">
<link rel="preconnect" href="${address}">
<script src="${address}/script.js"></script>
<script>${script}</script>
<style>
@import "${address}/import.css";
@font-face { font-family: far; src: url("${address}/font.woff2"); }
body { margin: 0; background: ${closedPageColours.top}; font-family: far; }
.far { background: url("${address}/background.png"); }
</style>
</head>
<body onload="${script}">
<p class="far">Text</p>
<img src="${address}/image.png" srcset="${address}/image-2.png 2x" onerror="${script}">
<img src="data:," onerror="${script}">
<video src="${address}/film.mp4" poster="${address}/poster.png" autoplay></video>
<iframe src="${address}/frame.html"></iframe>
<iframe srcdoc="&lt;img src='${address}/inner-frame.png'&gt;"></iframe>
<object data="${address}/object"></object>
<embed src="${address}/embed">
<svg width="1" height="1" onload="${script}"><image href="${address}/drawing.png"/></svg>
<a href="#part" ${at("part")}></a>
<a href="${address}/absolute" ping="${address}/ping" onclick="${script}" ${at("absolute")}></a>
<a href="relative" ${at("relative")}></a>
<svg ${at("drawing")}><a href="${address}/drawing"><rect width="2000" height="${pressHeight}" fill="transparent"/></a></svg>
<a href="${address}/window" target="_blank" ${at("new window")}></a>
<a href="${app}" target="_top" ${at("address of the app")}></a>
<form action="${address}/form"><button ${at("form")}></button></form>
<div style="height:3000px"></div>
<div id="part" style="height:3000px;background:${closedPageColours.part}"></div>
</body>
</html>`;
}

const quoted = (text: string) => text.replaceAll("&", "&amp;").replaceAll('"', "&quot;");

/** The frame that the app made for a page, with another page in it as it is, not cleaned. */
export function withPage(frame: string, page: string) {
  const swapped = frame.replace(/<html>[^]*<\/html>/, () => quoted(page));
  if (swapped === frame) throw new Error("The app's frame holds no page");
  return swapped;
}
