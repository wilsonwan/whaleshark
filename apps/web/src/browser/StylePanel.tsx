import { useState } from "react";
import { pageProperties, validPageStyle, type PageProperty } from "@whaleshark/protocol";
import { Input } from "../ui/Input";
import { IconButton } from "../ui/IconButton";
import { RotateCcw } from "lucide-react";
import type { BrowserMark } from "./page-note";

const labels: Record<PageProperty, string> = {
  "font-family": "Font family",
  "font-size": "Font size (px)",
  "font-weight": "Weight",
  "line-height": "Line height",
  color: "Text colour",
  "background-color": "Background colour",
  opacity: "Opacity",
  "border-radius": "Corner radius",
  width: "Width",
  height: "Height",
  padding: "Padding",
  margin: "Margin",
  gap: "Gap",
};
function css(property: PageProperty, text: string) {
  if (
    ["font-size", "border-radius", "width", "height", "padding", "margin", "gap"].includes(
      property,
    ) &&
    /^-?\d+(\.\d+)?$/.test(text)
  )
    return text + "px";
  return text;
}

function StyleField({ mark, property }: { mark: BrowserMark; property: PageProperty }) {
  const [editing, setEditing] = useState<string>();
  const values = mark.elements.map((e) => e.styles?.[property] ?? "");
  const mixed = new Set(values).size > 1;
  const current = mixed ? "" : values[0]!;
  const changed = mark.elements.some((e) => e.changes.some((c) => c.property === property));
  function apply(value: string) {
    mark.enqueue(async () => {
      await mark.update({ kind: "style", property, value });
    });
  }
  return (
    <div className="flex items-center gap-1">
      <label className="flex min-w-0 flex-1 items-center gap-1">
        <span className="w-28 shrink-0">{labels[property]}</span>
        <Input
          className="h-7 px-1"
          value={editing ?? current}
          placeholder={mixed ? "Mixed" : ""}
          onFocus={(event) => event.currentTarget.select()}
          disabled={mark.adding}
          aria-invalid={!!editing && !validPageStyle(property, css(property, editing))}
          onChange={(event) => {
            const text = event.target.value;
            setEditing(text);
            const value = css(property, text.trim());
            if (validPageStyle(property, value)) apply(value);
          }}
          onBlur={() => setEditing(undefined)}
        />
      </label>
      <IconButton
        label={"Reset " + labels[property]}
        icon={<RotateCcw />}
        disabled={!changed || mark.adding}
        onClick={() => apply("")}
      />
    </div>
  );
}

export function StylePanel({ mark }: { mark: BrowserMark }) {
  return (
    <div
      role="group"
      aria-label="Try a style"
      className="flex max-h-64 shrink-0 flex-col gap-1 overflow-y-auto border-t border-line pt-2 text-small"
    >
      {pageProperties.map((property) => (
        <StyleField key={property} mark={mark} property={property} />
      ))}
    </div>
  );
}
