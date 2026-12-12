import { PathText } from "../git/PathText";
import { plainText } from "../git/paths";
import { Input, type InputProps } from "../ui/Input";

export function WorktreeInput({ value, ...props }: InputProps & { value: string }) {
  const shown = plainText(value);
  const reveal = shown !== value;
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <Input {...props} mono value={value} aria-description={reveal ? shown : undefined} />
      {reveal && (
        <span aria-hidden className="max-w-56 font-code text-code wrap-anywhere">
          <PathText text={value} />
        </span>
      )}
    </div>
  );
}
