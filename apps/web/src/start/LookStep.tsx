import { useSavedSetting } from "../saved-settings";
import { modeLabels, type Mode } from "../theme";
import { ChoiceCard, ChoiceCards } from "../ui/ChoiceCard";
import { cx } from "../ui/classes";

const looks: readonly { mode: Mode; schemes: readonly ("scheme-light" | "scheme-dark")[] }[] = [
  { mode: "light", schemes: ["scheme-light"] },
  { mode: "dark", schemes: ["scheme-dark"] },
  { mode: "system", schemes: ["scheme-light", "scheme-dark"] },
];

export function LookStep({ titleId }: { titleId: string }) {
  const [theme, setTheme] = useSavedSetting("theme");
  return (
    <ChoiceCards
      aria-labelledby={titleId}
      value={theme}
      onValueChange={setTheme}
      className="grid gap-2.5 @min-[28rem]:grid-cols-3"
    >
      {looks.map(({ mode, schemes }) => (
        <ChoiceCard
          key={mode}
          value={mode}
          name={modeLabels[mode]}
          picture={
            <span
              aria-hidden
              className="relative flex h-24 overflow-hidden rounded-row border border-line-strong"
            >
              {schemes.map((scheme, index) => (
                <Preview key={scheme} scheme={scheme} half={index > 0} />
              ))}
            </span>
          }
        />
      ))}
    </ChoiceCards>
  );
}

/** A small drawing of the app. With `half`, only its right half shows. */
function Preview({ scheme, half }: { scheme: string; half: boolean }) {
  return (
    <span
      className={cx(
        scheme,
        "absolute inset-0 flex gap-1 bg-(--bg-window) p-1",
        half && "[clip-path:inset(0_0_0_50%)]",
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
