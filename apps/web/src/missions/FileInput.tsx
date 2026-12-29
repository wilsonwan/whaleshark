import { useState, type Ref } from "react";
import { fromDialog } from "./chosen-files";

/** The dialog of the system for files, or for one folder with all that is in it. A click opens it. */
export function FileInput({
  ref,
  isFolder = false,
  onChoose,
}: {
  ref: Ref<HTMLInputElement>;
  isFolder?: boolean;
  onChoose: (read: ReturnType<typeof fromDialog>) => void;
}) {
  const [pick, setPick] = useState(0);
  return (
    <input
      key={pick}
      ref={ref}
      type="file"
      hidden
      multiple
      aria-label={isFolder ? "A folder to add" : "Files to add"}
      {...(isFolder && { webkitdirectory: "" })}
      onChange={({ currentTarget: { files } }) => {
        if (!files || (!files.length && !isFolder)) return;
        onChoose(fromDialog(files));
        // Clearing the input can empty the FileList while the choice is still being read.
        setPick(pick + 1);
      }}
    />
  );
}
