import { memo } from "react";
import { encode } from "uqr";
import type { PairingCode } from "@whaleshark/protocol";

export const PairingQr = memo(function PairingQr({
  code,
}: {
  code: Pick<PairingCode, "name" | "text">;
}) {
  const { size, data } = encode(code.text, { ecc: "M", boostEcc: true, maxVersion: 25, border: 4 });
  const pixels = Math.floor(384 / size) * size;
  const shown = `min(${pixels}px, 100dvh - 308px)`;
  let path = "";
  for (const [y, row] of data.entries()) {
    for (let x = 0; x < size;) {
      if (!row[x]) {
        x++;
        continue;
      }
      const start = x;
      while (row[x]) x++;
      path += `M${start} ${y}h${x - start}v1H${start}z`;
    }
  }
  return (
    <svg
      role="img"
      aria-label={`Code for ${code.name}`}
      width={pixels}
      height={pixels}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      style={{ width: shown, height: shown }}
      className="shrink-0 bg-(--qr-light)"
    >
      <path d={path} fill="var(--qr-dark)" />
    </svg>
  );
});
