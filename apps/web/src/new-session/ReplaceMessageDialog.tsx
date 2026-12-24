import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";

export function ReplaceMessageDialog({
  onReplace,
  onCancel,
}: {
  onReplace: () => void;
  onCancel: () => void;
}) {
  return (
    <Dialog
      open
      title="Replace the message you were writing in New session?"
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
      footer={
        <>
          <Button onClick={onCancel}>Cancel</Button>
          <Button onClick={onReplace}>Replace</Button>
        </>
      }
    />
  );
}
