import type { Ref } from "react";
import { fromDialog, type Chosen } from "./chosen-files";

/** The dialog of the system for files, or for one folder with all that is in it. A click opens it. */
export function FileInput({
  ref,
  isFolder = false,
  onChoose,
}: {
  ref: Ref<HTMLInputElement>;
  isFolder?: boolean;
  onChoose: (chosen: Chosen) => void;
}) {
  return (
    <input
      ref={ref}
      type="file"
      hidden
      multiple
      aria-label={isFolder ? "A folder to add" : "Files to add"}
      {...(isFolder && { webkitdirectory: "" })}
      onChange={({ currentTarget }) => {
        const chosen = fromDialog(currentTarget.files ?? []);
        currentTarget.value = "";
        onChoose(chosen);
      }}
    />
  );
}
