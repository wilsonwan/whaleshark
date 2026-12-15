import { mkdirSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname } from "node:path";
import { pathToFileURL } from "node:url";

export type Shape = [tag: string, attributes: Record<string, string>];

/** The Lucide icons the Android app draws, by their name in Kotlin. */
export const lucideIcons = {
  server: "server",
  cloud: "cloud",
  monitor: "monitor",
  laptop: "laptop",
  pcCase: "pc-case",
  circuitBoard: "circuit-board",
  container: "container",
  check: "check",
  chevronRight: "chevron-right",
  search: "search",
};

/** The icons `ConnectionIcon.tsx` in the web app draws itself, as Lucide has none like them. */
export const ownIcons: Record<string, Shape[]> = {
  miniPc: [
    ["rect", { x: "3", y: "7", width: "18", height: "10", rx: "2" }],
    ["path", { d: "M7 12h5" }],
    ["path", { d: "M17 12h.01" }],
    ["path", { d: "M7 17v2" }],
    ["path", { d: "M17 17v2" }],
  ],
  penguin: [
    [
      "path",
      {
        d: "M12 2C9.2 2 8 4 8 6.5c0 3.5-3.5 5.5-3.5 10C4.5 19 6 21 8 21h8c2 0 3.5-2 3.5-4.5 0-4.5-3.5-6.5-3.5-10C16 4 14.8 2 12 2Z",
      },
    ],
    ["path", { d: "M10.5 6.5h.01" }],
    ["path", { d: "M13.5 6.5h.01" }],
    ["path", { d: "m10.5 9.5 1.5 1.5 1.5-1.5" }],
    ["path", { d: "M9 21c-.5-4 1-6 3-6s3.5 2 3 6" }],
  ],
};

function numbers(attributes: Record<string, string>, names: string[]) {
  return names.map((name) => {
    const value = Number(attributes[name]);
    if (attributes[name] === undefined || !Number.isFinite(value)) {
      throw new Error(`a shape has no number for ${name}`);
    }
    return value;
  });
}

/** Writes an SVG shape as the data of a path. */
export function pathData([tag, attributes]: Shape): string {
  if (tag === "path") {
    const { d } = attributes;
    if (!d || !/^[\w\s.,-]+$/.test(d)) throw new Error("a path has no data this script converts");
    return d;
  }
  if (tag === "line") {
    const [x1, y1, x2, y2] = numbers(attributes, ["x1", "y1", "x2", "y2"]);
    return `M${x1} ${y1}L${x2} ${y2}`;
  }
  if (tag === "circle") {
    const [cx, cy, r] = numbers(attributes, ["cx", "cy", "r"]) as [number, number, number];
    return `M${cx - r} ${cy}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0Z`;
  }
  if (tag === "rect") {
    const [x, y, width, height, r] = numbers(attributes, ["x", "y", "width", "height", "rx"]) as [
      number,
      number,
      number,
      number,
      number,
    ];
    if ((attributes.ry ?? attributes.rx) !== attributes.rx) {
      throw new Error("a rect has two corner radii");
    }
    const corner = (dx: number, dy: number) => `a${r} ${r} 0 0 1 ${dx} ${dy}`;
    return [
      `M${x + r} ${y}h${width - 2 * r}${corner(r, r)}`,
      `v${height - 2 * r}${corner(-r, r)}`,
      `h${2 * r - width}${corner(-r, -r)}`,
      `v${2 * r - height}${corner(r, -r)}Z`,
    ].join("");
  }
  throw new Error(`<${tag}> is not a shape this script converts`);
}

export function iconsKotlin(icons: Record<string, Shape[]>): string {
  return [
    "package io.github.wilsonwan.whaleshark.theme",
    "",
    "object LineIcons {",
    ...Object.entries(icons).map(
      ([name, shapes]) =>
        `  val ${name} = lineIcon("${name}", ${shapes.map((shape) => `"${pathData(shape)}"`).join(", ")})`,
    ),
    "}",
    "",
  ].join("\n");
}

async function lucideShapes(name: string): Promise<Shape[]> {
  const web = createRequire(new URL("../apps/web/package.json", import.meta.url));
  const file = pathToFileURL(web.resolve(`lucide-react/icons/${name}`));
  const { __iconData } = (await import(file.href)) as {
    __iconData?: { size: number; node: Shape[] };
  };
  if (__iconData?.size !== 24) throw new Error(`Lucide's ${name} is not an icon of 24 by 24`);
  return __iconData.node;
}

export async function writeIcons(outPath: string) {
  const icons: Record<string, Shape[]> = {};
  for (const [name, lucide] of Object.entries(lucideIcons))
    icons[name] = await lucideShapes(lucide);
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, iconsKotlin({ ...icons, ...ownIcons }));
}
