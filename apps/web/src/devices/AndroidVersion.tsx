import { useRef, useState } from "react";
import type { MoreVersion } from "@whaleshark/protocol";
import type { Outcome } from "../sessions";
import { Select } from "../ui/Select";
import type { DevicePort } from "./source";
import { inSize } from "./words";

/** The versions of Android for a new emulator. Those to download are asked for once it opens. */
export function AndroidVersion({
  port,
  versions,
  value,
  onValueChange,
  "aria-labelledby": label,
}: {
  port: DevicePort;
  /** Those that the computer has. */
  versions: string[];
  value: string;
  onValueChange: (version: string) => void;
  "aria-labelledby": string;
}) {
  const [more, setMore] = useState<Outcome<{ versions: MoreVersion[] }>>();
  const isAsking = useRef(false);
  const ask = async () => {
    if (isAsking.current || more?.ok) return;
    isAsking.current = true;
    setMore(undefined);
    setMore(await port.moreVersions());
    isAsking.current = false;
  };
  const others = more?.ok ? more.value.versions : [];
  const notice = !more ? "Looking for others" : more.ok ? undefined : more.failure.message;
  return (
    <Select
      aria-labelledby={label}
      className="w-auto! min-w-32"
      items={[
        ...versions.map((version) => ({ value: version, label: version })),
        ...others
          .filter(({ version }) => !versions.includes(version))
          .map(({ version, download }) => ({
            value: version,
            label: version,
            note: `${inSize(download)} to download`,
          })),
      ]}
      value={value}
      onValueChange={onValueChange}
      onOpenChange={(isOpen) => {
        if (isOpen) void ask();
      }}
      notice={
        notice && (
          <p role="status" className="px-3.5 pt-1 pb-3 text-small text-muted">
            {notice}
          </p>
        )
      }
    />
  );
}
