import { memo, useEffect, useState } from "react";
import { Revealed } from "../ui/Revealed";
import { CopyButton } from "../ui/CopyButton";
import { highlight, highlightedNow, languageName, type HighlightedCode } from "./highlight";

interface Highlighted {
  lang: string;
  text: string;
  code: HighlightedCode | null;
}

export const CodeBlock = memo(function CodeBlock({
  lang,
  text,
  highlightable,
  reveal = false,
}: {
  lang: string | null;
  text: string;
  /** False while the block's closing fence has not arrived. */
  highlightable: boolean;
  reveal?: boolean;
}) {
  const renderText = (value: string, key?: number) =>
    reveal ? <Revealed key={key} text={value} /> : value;
  const code = text.replace(/\n$/, "");
  const wanted = lang !== null && highlightable;
  const [result, setResult] = useState<Highlighted | null>(() => {
    if (!wanted) return null;
    const now = highlightedNow(lang, code);
    return now === undefined ? null : { lang, text: code, code: now };
  });
  useEffect(() => {
    if (!wanted) return;
    let live = true;
    void highlight(lang, code).then((highlighted) => {
      if (live) setResult({ lang, text: code, code: highlighted });
    });
    return () => {
      live = false;
    };
  }, [wanted, lang, code]);
  const tokens = wanted && result?.lang === lang && result.text === code ? result.code : null;

  return (
    <div className="min-w-0 overflow-hidden rounded-card bg-fill">
      <div className="flex h-8 items-center justify-between gap-2 border-b border-line pr-0.5 pl-3">
        <span className="truncate text-meta text-subtle">{renderText(languageName(lang))}</span>
        <CopyButton what="code" write={() => navigator.clipboard?.writeText(code)} />
      </div>
      <pre
        data-leaf
        data-highlighted={tokens ? "" : undefined}
        className="overflow-x-auto px-3 py-2 font-code text-code whitespace-pre"
      >
        <code>
          {tokens
            ? tokens.map((line, index) => (
                <span key={index}>
                  {index > 0 ? "\n" : null}
                  {line.map((token, position) =>
                    token.className ? (
                      <span key={position} className={token.className}>
                        {renderText(token.content)}
                      </span>
                    ) : (
                      renderText(token.content, position)
                    ),
                  )}
                </span>
              ))
            : renderText(code)}
        </code>
      </pre>
    </div>
  );
});
