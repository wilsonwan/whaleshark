import { useSavedSetting } from "../saved-settings";
import { PixelSetting, ZoomSetting } from "../settings";
import type { Mode } from "../theme";
import { ChoiceCards, PictureChoice } from "../ui/ChoiceCard";
import { cx } from "../ui/classes";

const looks: readonly {
  mode: Mode;
  name: string;
  schemes: readonly ("scheme-light" | "scheme-dark")[];
}[] = [
  { mode: "light", name: "Light", schemes: ["scheme-light"] },
  { mode: "dark", name: "Dark", schemes: ["scheme-dark"] },
  { mode: "system", name: "Like the system", schemes: ["scheme-light", "scheme-dark"] },
];

export function LookStep({ titleId }: { titleId: string }) {
  const [theme, setTheme] = useSavedSetting("theme");
  return (
    <div className="flex flex-col gap-4">
      <ChoiceCards
        aria-labelledby={titleId}
        value={theme}
        onValueChange={setTheme}
        className="grid grid-cols-3 gap-2.5"
      >
        {looks.map(({ mode, name, schemes }) => (
          <PictureChoice key={mode} value={mode} name={name}>
            {schemes.map((scheme, index) => (
              <Preview key={scheme} scheme={scheme} half={index > 0} />
            ))}
          </PictureChoice>
        ))}
      </ChoiceCards>
      <div className="-mx-3.5 flex flex-col gap-1">
        <ZoomSetting description="Everything larger or smaller" />
        <PixelSetting setting="messageTextSize" name="Message size" />
      </div>
      <p
        aria-hidden
        className="max-w-full self-end rounded-card bg-(--user-msg-bg) px-3.5 py-2 text-prose"
      >
        This is how messages look.
      </p>
    </div>
  );
}

/** A small drawing of the app. With `half`, only its right half shows. */
function Preview({ scheme, half }: { scheme: string; half: boolean }) {
  return (
    <span
      className={cx(
        scheme,
        "absolute inset-0 flex gap-1 bg-(--bg-window) p-1",
        half && "[clip-path:polygon(58%_0,100%_0,100%_100%,42%_100%)]",
      )}
    >
      <span className="flex w-1/4 flex-col gap-1.5 p-1.5">
        <span className="h-1.5 rounded-full bg-(--text-muted)" />
        <span className="h-1.5 w-2/3 rounded-full bg-(--border-strong)" />
        <span className="h-1.5 w-4/5 rounded-full bg-(--border-strong)" />
      </span>
      <span className="flex flex-1 flex-col gap-1.5 rounded-mark bg-(--bg-sheet) p-2">
        <span className="h-3 w-1/2 self-end rounded-full bg-(--user-msg-bg)" />
        <span className="h-1.5 w-4/5 rounded-full bg-(--text-muted)" />
        <span className="h-1.5 w-3/5 rounded-full bg-(--text-muted)" />
        <span className="mt-auto flex h-4 items-center justify-end rounded-full bg-(--bg-fill-strong) px-1">
          <span className="size-2.5 rounded-full bg-(--accent)" />
        </span>
      </span>
    </span>
  );
}
