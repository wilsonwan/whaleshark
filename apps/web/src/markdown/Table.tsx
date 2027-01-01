import { Check, ChevronDown, Copy } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { copiedFor } from "../ui/CopyButton";
import { IconButton } from "../ui/IconButton";
import { Menu, MenuItem } from "../ui/Menu";
import { copyTable, formats, type Format } from "./table-copy";

export function Table({
  source,
  rows,
  children,
}: {
  source: string;
  rows: string[][];
  children: ReactNode;
}) {
  const [status, setStatus] = useState("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const copy = async (format: Format) => {
    clearTimeout(timer.current);
    setStatus("");
    try {
      const pending = copyTable(rows, source, format);
      if (!pending) {
        setStatus(format + " copy unavailable");
        return;
      }
      await pending;
      setStatus("Copied table");
      timer.current = setTimeout(() => setStatus(""), copiedFor);
    } catch {
      setStatus("Could not copy table");
    }
  };
  return (
    <div data-table="" className="max-w-full overflow-hidden rounded-card border border-line">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-ui wrap-normal">{children}</table>
      </div>
      <div className="flex items-center justify-end gap-1 p-0.5 bg-fill select-none">
        <span role="status" className="text-ui">
          {status}
        </span>
        <IconButton
          label="Copy table"
          icon={status === "Copied table" ? <Check /> : <Copy />}
          onClick={() => void copy("Table")}
        />
        <Menu align="end" trigger={<IconButton label="Copy table as" icon={<ChevronDown />} />}>
          {formats.map((format) => (
            <MenuItem key={format} onClick={() => void copy(format)}>
              {format}
            </MenuItem>
          ))}
        </Menu>
      </div>
    </div>
  );
}
