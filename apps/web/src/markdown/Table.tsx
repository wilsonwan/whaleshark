import { useRef, type ReactNode } from "react";
import { CopyButton } from "../ui/CopyButton";

function copyTable(table: HTMLTableElement, source: string) {
  if (!navigator.clipboard?.write || typeof ClipboardItem === "undefined")
    return navigator.clipboard?.writeText(source);
  const clean = document.createElement("table");
  for (const row of table.rows) {
    const line = clean.insertRow();
    for (const cell of row.cells) {
      const value = document.createElement(cell.localName);
      value.textContent = cell.textContent;
      line.append(value);
    }
  }
  return navigator.clipboard.write([
    new ClipboardItem({
      "text/plain": new Blob([source], { type: "text/plain" }),
      "text/html": new Blob([clean.outerHTML], { type: "text/html" }),
    }),
  ]);
}

export function Table({ source, children }: { source: string; children: ReactNode }) {
  const table = useRef<HTMLTableElement>(null);
  return (
    <div
      data-table=""
      className="relative max-w-full overflow-hidden rounded-card border border-line"
    >
      <div className="overflow-x-auto">
        <table ref={table} className="w-full border-collapse text-ui wrap-normal">
          {children}
        </table>
      </div>
      <div className="absolute top-0.5 right-0.5 rounded-row bg-fill">
        <CopyButton what="table" write={() => copyTable(table.current!, source)} />
      </div>
    </div>
  );
}
