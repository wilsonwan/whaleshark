import { fileViewsFeature, maxReadSvgBytes } from "@whaleshark/protocol";
import { memo, useEffect, useMemo, useRef } from "react";
import { useSavedSetting } from "../saved-settings";
import { FollowAnswerLink, Markdown, separatedRows } from "../markdown";
import { hasFeature, useConnection } from "../sessions";
import { SegmentedControl } from "../ui/SegmentedControl";
import { ClosedPage } from "./ClosedPage";
import type { OpenFile } from "./document";
import { readingArea } from "./reading-area";
import type { FilesStore } from "./store";
import { readTable } from "./table";

const maxPageBytes = 4 * 1024 * 1024;

function formatOf(file: OpenFile) {
  if (file.kind !== "text" || !file.size) return;
  const extension = /\.([^./]+)$/.exec(file.path)?.[1]?.toLowerCase();
  if (extension === "md" || extension === "markdown")
    return file.fitsInMemory ? "markdown" : undefined;
  if (extension === "html" || extension === "htm")
    return file.size <= maxPageBytes ? "html" : undefined;
  if (!file.linkedItem && extension === "svg")
    return file.size <= maxReadSvgBytes ? "svg" : undefined;
  if (extension === "csv" || extension === "tsv") return extension;
}

export function useFileView(file: OpenFile, store: Pick<FilesStore, "showRaw">, remember = true) {
  const connection = useConnection();
  const canShow =
    hasFeature(connection, fileViewsFeature) ||
    (connection.source === "server" && connection.lastFeatures?.includes(fileViewsFeature));
  const format = canShow ? formatOf(file) : undefined;
  const [saved, save] = useSavedSetting(`files.${format ?? "markdown"}`);
  const raw = file.raw ?? saved;
  const control = format ? (
    <SegmentedControl
      aria-label="File view"
      options={[
        { label: "Shown", value: "Shown" },
        { label: "Raw", value: "Raw" },
      ]}
      value={raw ? "Raw" : "Shown"}
      onValueChange={(choice) => {
        store.showRaw(choice === "Raw");
        if (remember) save(choice === "Raw");
      }}
    />
  ) : null;
  return { control, shown: raw ? undefined : format } as const;
}

const Table = memo(function Table({ rows, path }: { rows: string[][]; path?: string }) {
  const ref = useRef<HTMLTableElement>(null);
  useEffect(() => {
    const table = ref.current!;
    function copy(event: ClipboardEvent) {
      const selection = document.getSelection();
      if (
        event.defaultPrevented ||
        !event.clipboardData ||
        !selection ||
        selection.rangeCount !== 1 ||
        selection.isCollapsed
      )
        return;
      const range = selection.getRangeAt(0);
      if (!table.contains(range.startContainer) || !table.contains(range.endContainer)) return;
      function cellAt(node: Node) {
        return (node instanceof Element ? node : node.parentElement)?.closest<HTMLTableCellElement>(
          "td,th",
        );
      }
      let first = cellAt(range.startContainer);
      let last = cellAt(range.endContainer);
      if (!first || !last) {
        for (const row of table.rows) {
          if (!range.intersectsNode(row)) continue;
          for (const cell of row.cells) {
            if (!range.intersectsNode(cell)) continue;
            first ??= cell;
            last = cell;
          }
        }
      }
      if (!first || !last || first === last) return;
      const start = first.closest("tr")!.rowIndex;
      const end = last.closest("tr")!.rowIndex;
      const values = rows.slice(start, end + 1);
      const column = first.cellIndex;
      values[0] = values[0]!.map((value, index) => (index < column ? "" : value));
      values[end - start] = values[end - start]!.slice(0, last.cellIndex + 1);
      event.clipboardData.setData("text/plain", separatedRows(values, "\t"));
      event.preventDefault();
    }
    document.addEventListener("copy", copy);
    return () => document.removeEventListener("copy", copy);
  }, [rows]);
  return (
    <div
      data-reading-area=""
      {...(path !== undefined && readingArea(path))}
      className="-outline-offset-2 min-h-0 flex-1 overflow-auto overscroll-contain select-text"
    >
      <table ref={ref} className="w-full text-left whitespace-pre">
        <thead className="sticky top-0 z-10 bg-sheet">
          <tr>
            {rows[0]?.map((cell, i) => (
              <th key={i} className="px-2 py-1 font-semibold">
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.slice(1).map((row, i) => (
            <tr key={i}>
              {row.map((cell, j) => (
                <td key={j} className="px-2 py-1 align-top">
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
});

export function Shown({
  file,
  store,
  format,
  quotable,
  inDialog = false,
}: {
  file: OpenFile;
  store: Pick<FilesStore, "more">;
  format: "markdown" | "html" | "csv" | "tsv";
  quotable: boolean;
  inDialog?: boolean;
}) {
  const text = file.text;
  const table = useMemo(
    () =>
      format === "csv" || format === "tsv" ? readTable(text, format === "csv" ? "," : "\t") : null,
    [text, format],
  );
  const complete = file.next === null || table?.moreRows;
  useEffect(() => {
    if (!complete) store.more();
  }, [complete, store, file, file.loading, file.next]);
  if (!complete) return null;
  if (format === "html") return <ClosedPage path={file.path} text={text} inDialog={inDialog} />;
  if (!table)
    return (
      <div
        data-quote-body={quotable ? file.path : undefined}
        data-reading-area=""
        {...(inDialog && readingArea(file.path))}
        className="-outline-offset-2 min-h-0 flex-1 overflow-auto p-2 select-text"
      >
        <FollowAnswerLink value={null}>
          <Markdown formulas text={text.replace(/^\uFEFF/, "")} />
        </FollowAnswerLink>
      </div>
    );
  return (
    <>
      <Table rows={table.rows} path={inDialog ? file.path : undefined} />
      {table.more || file.truncated ? (
        <p className="p-2 text-muted">More rows or columns are not shown.</p>
      ) : null}
    </>
  );
}
