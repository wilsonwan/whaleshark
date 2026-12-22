import { BookMarked } from "lucide-react";
import { Dialog } from "../ui/Dialog";

/** Where saved prompts will live. For now it only says they are coming. */
export function SavedPrompts({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Saved prompts">
      <div className="flex flex-col items-center gap-2 py-6 text-center">
        <span className="grid size-10 place-items-center rounded-card bg-accent-soft text-accent [&_svg]:size-5">
          <BookMarked aria-hidden />
        </span>
        <p className="font-medium text-primary">Saved prompts</p>
        <p className="text-muted">Coming soon</p>
      </div>
    </Dialog>
  );
}
