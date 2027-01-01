type Rows = readonly string[][];

export function separatedRows(rows: Rows, separator: "," | "\t") {
  return rows
    .map((row) =>
      row
        .map((cell) =>
          cell.includes(separator) || /["\r\n]/.test(cell)
            ? '"' + cell.replaceAll('"', '""') + '"'
            : cell,
        )
        .join(separator),
    )
    .join("\n");
}

function html(rows: Rows) {
  const table = document.createElement("table");
  rows.forEach((row, index) => {
    const line = table.insertRow();
    for (const cell of row) {
      const value = document.createElement(index === 0 ? "th" : "td");
      value.textContent = cell;
      line.append(value);
    }
  });
  return table.outerHTML;
}

function lines(rows: Rows) {
  return rows.map((row) => row.map((cell) => cell.split(/\r\n?|\n/)));
}

function columns(rows: Rows) {
  const data = lines(rows);
  const widths = rows[0]!.map(() => 0);
  for (const row of data)
    row.forEach((cell, i) => {
      for (const line of cell) widths[i] = Math.max(widths[i]!, line.length);
    });
  return data
    .flatMap((row) =>
      Array.from({ length: Math.max(...row.map((cell) => cell.length)) }, (_, line) =>
        row
          .map((cell, i) => (cell[line] ?? "").padEnd(widths[i]!))
          .join("  ")
          .trimEnd(),
      ),
    )
    .join("\n");
}

function pictureColours(canvas: HTMLCanvasElement) {
  canvas.hidden = true;
  canvas.style.colorScheme = "light";
  canvas.style.backgroundColor = "var(--bg-sheet)";
  canvas.style.borderTopColor = "var(--border-subtle)";
  canvas.style.color = "var(--text-primary)";
  document.body.append(canvas);
  try {
    const { backgroundColor, borderTopColor, color } = getComputedStyle(canvas);
    return { surface: backgroundColor, border: borderTopColor, text: color };
  } finally {
    canvas.remove();
  }
}

function picture(rows: Rows) {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("Canvas unavailable");
  const data = lines(rows);
  const font = (index: number) => (index === 0 ? "bold 16px sans-serif" : "16px sans-serif");
  const widths = rows[0]!.map(() => 0);
  const heights = data.map((row, index) => {
    ctx.font = font(index);
    let height = 0;
    row.forEach((cell, i) => {
      height = Math.max(height, cell.length * 24 + 12);
      for (const line of cell)
        widths[i] = Math.max(widths[i]!, Math.ceil(ctx.measureText(line).width) + 24);
    });
    return height;
  });
  const sum = (sizes: number[]) => sizes.reduce((total, size) => total + size, 1);
  const width = sum(widths);
  const height = sum(heights);
  if (width * height > 32_000_000) throw new Error("Table too large for a picture");
  canvas.width = width;
  canvas.height = height;
  const palette = pictureColours(canvas);
  ctx.fillStyle = palette.surface;
  ctx.fillRect(0, 0, width, height);
  ctx.strokeStyle = palette.border;
  ctx.fillStyle = palette.text;
  let y = 0.5;
  data.forEach((row, index) => {
    ctx.font = font(index);
    let x = 0.5;
    row.forEach((cell, i) => {
      ctx.strokeRect(x, y, widths[i]!, heights[index]!);
      cell.forEach((line, n) => ctx.fillText(line, x + 12, y + 24 + n * 24));
      x += widths[i]!;
    });
    y += heights[index]!;
  });
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob(
      (blob) => (blob ? resolve(blob) : reject(new Error("Picture unavailable"))),
      "image/png",
    );
  });
}

async function writePicture(png: Promise<Blob>) {
  await navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
}

export const formats = ["Markdown", "CSV", "HTML", "Plain columns", "Picture"] as const;
export type Format = (typeof formats)[number] | "Table";

export function copyTable(rows: Rows, source: string, format: Format) {
  const rich =
    typeof navigator.clipboard?.write === "function" && typeof ClipboardItem !== "undefined";
  if (format === "Picture") {
    if (!rich || ClipboardItem.supports?.("image/png") === false) return;
    const png = picture(rows);
    return Promise.all([png, writePicture(png)]);
  }
  if (format === "Table" && rich && ClipboardItem.supports?.("text/html") !== false) {
    return navigator.clipboard.write([
      new ClipboardItem({
        "text/plain": new Blob([source], { type: "text/plain" }),
        "text/html": new Blob([html(rows)], { type: "text/html" }),
      }),
    ]);
  }
  const text =
    format === "CSV"
      ? separatedRows(rows, ",")
      : format === "HTML"
        ? html(rows)
        : format === "Plain columns"
          ? columns(rows)
          : source;
  return navigator.clipboard?.writeText?.(text);
}
