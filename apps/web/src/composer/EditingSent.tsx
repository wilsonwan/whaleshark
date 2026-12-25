import { X } from "lucide-react";
import { IconButton } from "../ui/IconButton";
import type { Draft } from "./drafts";
import { stopEditingSent } from "./put-back";

/** Says that the next message takes the place of an earlier one, and lets the person leave that. */
export function EditingSent({ draft, onStopped }: { draft: Draft; onStopped: () => void }) {
  return (
    <div role="status" className="box-row flex items-center gap-2 text-muted">
      <span className="flex-1 wrap-anywhere">
        Takes the place of your earlier message and all that came after it
      </span>
      <IconButton
        label="Stop editing"
        icon={<X />}
        onClick={() => {
          stopEditingSent(draft);
          onStopped();
        }}
      />
    </div>
  );
}
