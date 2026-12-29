import { X } from "lucide-react";
import { memo, useEffect, useEffectEvent, useState } from "react";
import { plainText } from "../git";
import { IconButton } from "../ui/IconButton";
import { Revealed } from "../ui/Revealed";
import { Tooltip } from "../ui/Tooltip";
import { useNear } from "../ui/use-near";
import { leftOutWords } from "./AddingLine";
import { Isolated } from "./FileRow";
import { KindSign } from "./FileSign";
import { sizeOf, type FormRow } from "./form-files";
import { amount, fileCount } from "./library-words";

/** How many rows are drawn at first, and then each time that the end of them comes into view. */
const drawnAtOnce = 40;
const rowHeight = 38;

/** The files in the form of a new project, one row for each file and for each copied folder. */
export const FormFileRows = memo(function FormFileRows({
  rows,
  onTakeOut,
}: {
  rows: readonly FormRow[];
  onTakeOut: (name: string) => void;
}) {
  const [drawn, setDrawn] = useState(drawnAtOnce);
  const more = rows.length - drawn;
  return (
    <>
      {rows.slice(0, drawn).map((row) => (
        <Row key={row.name} row={row} onTakeOut={onTakeOut} />
      ))}
      {more > 0 && (
        <Rest key={drawn} height={more * rowHeight} onNear={() => setDrawn(drawn + drawnAtOnce)} />
      )}
    </>
  );
});

function Rest({ height, onNear }: { height: number; onNear: () => void }) {
  const { place, near } = useNear<HTMLLIElement>();
  const draw = useEffectEvent(onNear);
  useEffect(() => {
    if (near) draw();
  }, [near]);
  return <li ref={place} aria-hidden style={{ height }} className="shrink-0" />;
}

function Row({ row, onTakeOut }: { row: FormRow; onTakeOut: (name: string) => void }) {
  const { name, isFolder, files, leftOut } = row;
  const size = amount(sizeOf(row));
  const sign = {
    kind: isFolder ? ("folder" as const) : ("file" as const),
    path: name,
    mediaType: (!isFolder && files[0]?.file.type) || null,
  };
  return (
    <li className="flex min-h-8.5 min-w-0 shrink-0 items-center gap-2.5">
      <span className="flex shrink-0 text-muted [&_svg]:size-4 [&_svg]:stroke-[1.75]">
        <KindSign entry={sign} />
      </span>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
          <Tooltip
            content={
              <bdi className="wrap-anywhere">
                <Revealed text={name} />
              </bdi>
            }
          >
            <span className="flex min-w-0 flex-1 basis-24">
              <Isolated>{name}</Isolated>
            </span>
          </Tooltip>
          <span className="max-w-full text-small text-muted tabular-nums">
            {isFolder ? `${fileCount(files.length)} · ${size}` : size}
          </span>
        </div>
        {leftOut > 0 && <span className="text-small text-muted">{leftOutWords(leftOut)}</span>}
      </div>
      <IconButton
        label={`Take out ${plainText(name)}`}
        tooltip={
          <>
            Take out{" "}
            <bdi className="wrap-anywhere">
              <Revealed text={name} />
            </bdi>
          </>
        }
        icon={<X />}
        onClick={() => onTakeOut(name)}
      />
    </li>
  );
}
