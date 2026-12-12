import { memo } from "react";
import { encode } from "uqr";
import type { PairingCode } from "../desktop/pairing";

export const PairingQr = memo(function PairingQr({ code }: { code: PairingCode }) {
  const { size, data } = encode(code.text, { ecc: "M", boostEcc: true, maxVersion: 25, border: 4 });
  const pixels = Math.floor(384 / size) * size;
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
      aria-label={`Pairing code for ${code.name}, with ${code.addresses.length} addresses`}
      width={pixels}
      height={pixels}
      viewBox={`0 0 ${size} ${size}`}
      shapeRendering="crispEdges"
      className="shrink-0 bg-(--qr-light)"
    >
      <path d={path} fill="var(--qr-dark)" />
    </svg>
  );
});
