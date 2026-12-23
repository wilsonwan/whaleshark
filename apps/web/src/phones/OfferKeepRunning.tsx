import { useDesktop } from "../connection";
import { useBackground, useSetBackground } from "../desktop";
import { Checkbox } from "../ui/Checkbox";

/** Offers the setting where a person needs it. */
export function OfferKeepRunning() {
  const background = useDesktop().linux?.background;
  const { on } = useBackground(background);
  const { busy, failure, set } = useSetBackground(background);
  if (!background) return null;
  return (
    <div className="flex flex-col gap-2 rounded-card bg-fill px-3.5 py-3">
      <Checkbox
        checked={on}
        disabled={busy}
        onCheckedChange={(next) => void set(next)}
        label="Keep running in the background"
        description="The phone can then also connect when you close the window. Whaleshark starts when you sign in to Windows. You can change this in Settings, under Windows."
      />
      {failure ? (
        <p role="alert" className="text-small text-error wrap-anywhere">
          {failure}
        </p>
      ) : null}
    </div>
  );
}
