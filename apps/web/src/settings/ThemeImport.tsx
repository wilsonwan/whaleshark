import { useId, useRef, useState } from "react";
import { importTheme, type ColourTheme } from "../theme";
import { Button } from "../ui/Button";
import { cx, fieldLook } from "../ui/classes";

export function ThemeImport({ review }: { review: (theme: ColourTheme) => void }) {
  const file = useRef<HTMLInputElement>(null);
  const request = useRef(0);
  const [source, setSource] = useState<string>();
  const [error, fail] = useState("");
  const errorId = useId();

  function parse(text: string) {
    request.current++;
    try {
      const theme = importTheme(text);
      fail("");
      setSource(undefined);
      review(theme);
    } catch (reason) {
      setSource(text);
      fail(reason instanceof Error ? reason.message : "Could not import the theme.");
    }
  }

  async function load(files: FileList) {
    const current = ++request.current;
    const selected = files[0];
    if (!selected || files.length !== 1) return fail("Choose one theme file at a time.");
    if (!/\.jsonc?$/i.test(selected.name)) return fail("Choose a .json or .jsonc theme file.");
    try {
      const text = await selected.text();
      if (request.current === current) parse(text);
    } catch {
      if (request.current === current)
        fail("Could not read the file. Choose another or paste its JSON.");
    }
  }

  return (
    <div
      role="group"
      aria-label="Import theme"
      className="flex flex-col gap-2 rounded-row border border-dashed border-line p-2 mx-3.5"
      onDragOver={(event) => event.preventDefault()}
      onDrop={(event) => {
        event.preventDefault();
        event.stopPropagation();
        void load(event.dataTransfer.files);
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <input
          hidden
          ref={file}
          type="file"
          accept=".json,.jsonc"
          onChange={(event) => {
            const input = event.currentTarget;
            if (input.files?.length) void load(input.files);
            input.value = "";
          }}
        />
        <Button size="small" onClick={() => file.current?.click()}>
          Import theme
        </Button>
        <span className="text-small text-muted">Drop a .json or .jsonc file here</span>
        {source === undefined && (
          <Button size="small" variant="quiet" onClick={() => setSource("")}>
            Paste JSON
          </Button>
        )}
      </div>
      {source !== undefined && (
        <>
          <textarea
            autoFocus
            aria-label="Theme JSON"
            aria-invalid={!!error}
            aria-describedby={error ? errorId : undefined}
            placeholder="Paste theme JSON here"
            spellCheck={false}
            className={cx(fieldLook, "resize-y p-2 font-code text-code")}
            rows={4}
            value={source}
            onChange={(event) => {
              request.current++;
              setSource(event.target.value);
              fail("");
            }}
          />
          <Button className="self-end" size="small" onClick={() => parse(source)}>
            Review theme
          </Button>
        </>
      )}
      {error && (
        <p id={errorId} role="alert" className="text-small text-error">
          {error}
        </p>
      )}
    </div>
  );
}
