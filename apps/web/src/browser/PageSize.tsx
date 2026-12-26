import { pageLength, type BrowserPreview } from "@whaleshark/protocol";
import { MonitorSmartphone, RotateCwSquare } from "lucide-react";
import { useState } from "react";
import { Button } from "../ui/Button";
import { IconButton } from "../ui/IconButton";
import { Input } from "../ui/Input";
import { Popover } from "../ui/Popover";
import { RadioGroup } from "../ui/RadioGroup";
import { SegmentedControl } from "../ui/SegmentedControl";

const phone = { width: 390, height: 844 };
const tablet = { width: 820, height: 1180 };
type Size = typeof phone;
function dimensions({ width, height }: Size) {
  return `${width} × ${height}`;
}
function turn({ width, height }: Size) {
  return { width: height, height: width };
}
function matches(size: Size, preset: Size) {
  return (
    (size.width === preset.width && size.height === preset.height) ||
    (size.width === preset.height && size.height === preset.width)
  );
}

export function PageSize({
  preview,
  scale,
  change,
}: {
  preview: BrowserPreview;
  scale?: number;
  change: (next: BrowserPreview) => void;
}) {
  const [open, setOpen] = useState(false);
  const [custom, setCustom] = useState(false);
  const { size, scheme } = preview;
  const selected = custom
    ? "custom"
    : !size
      ? "fit"
      : matches(size, phone)
        ? "phone"
        : matches(size, tablet)
          ? "tablet"
          : "custom";
  const sideways = !!size && size.width > size.height;
  const orient = (preset: Size) => (sideways ? turn(preset) : preset);
  const choose = (next: Size | null) => change({ ...preview, size: next });
  return (
    <>
      <Popover
        label="Page size and colour"
        side="bottom"
        open={open}
        onOpenChange={(value) => {
          setOpen(value);
          setCustom(false);
        }}
        trigger={
          <IconButton
            label="Page size and colour"
            icon={<MonitorSmartphone />}
            variant={size || scheme !== "app" ? "filled" : "plain"}
          />
        }
      >
        <div className="flex items-center justify-between">
          <span className="font-medium">Page size</span>
          <Button
            size="small"
            variant="quiet"
            aria-label="Rotate page"
            icon={<RotateCwSquare />}
            disabled={!size}
            onClick={() => size && choose(turn(size))}
          >
            Rotate
          </Button>
        </div>
        <RadioGroup
          aria-label="Page size"
          value={selected}
          options={[
            { value: "fit", label: "Fits the pane" },
            { value: "phone", label: "Phone", description: dimensions(orient(phone)) },
            { value: "tablet", label: "Tablet", description: dimensions(orient(tablet)) },
            { value: "custom", label: "Custom" },
          ]}
          onValueChange={(value) => {
            setCustom(value === "custom");
            if (value !== "custom")
              choose(value === "fit" ? null : orient(value === "phone" ? phone : tablet));
          }}
        />
        {selected === "custom" && (
          <CustomSize key={size && dimensions(size)} size={size ?? phone} choose={choose} />
        )}
        <div className="mt-1 border-t border-line pt-3 font-medium">Colour</div>
        <SegmentedControl
          aria-label="Page colour"
          value={scheme}
          options={[
            { value: "app", label: "Like the app" },
            { value: "light", label: "Light" },
            { value: "dark", label: "Dark" },
          ]}
          onValueChange={(value) => change({ ...preview, scheme: value })}
        />
      </Popover>
      {size && scale !== undefined && (
        <span className="text-small text-muted tabular-nums">{Math.round(100 * scale)}%</span>
      )}
    </>
  );
}
function CustomSize({ size, choose }: { size: Size; choose: (size: Size) => void }) {
  const [width, setWidth] = useState(String(size.width));
  const [height, setHeight] = useState(String(size.height));
  const valid = [width, height].every(
    (value) => /^\d+$/.test(value) && pageLength.safeParse(Number(value)).success,
  );
  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (valid) choose({ width: Number(width), height: Number(height) });
      }}
    >
      <div className="flex items-end gap-2">
        <label className="min-w-0 text-small text-muted">
          Width
          <Input inputMode="numeric" value={width} onChange={(e) => setWidth(e.target.value)} />
        </label>
        <label className="min-w-0 text-small text-muted">
          Height
          <Input inputMode="numeric" value={height} onChange={(e) => setHeight(e.target.value)} />
        </label>
        <Button className="shrink-0" type="submit" disabled={!valid}>
          Apply
        </Button>
      </div>
      {!valid && <span className="text-small text-error">Use whole numbers from 1 to 4096.</span>}
    </form>
  );
}
