import { Square, SquareCheck } from "lucide-react";
import { memo, useMemo, type ReactNode } from "react";
import { Revealed } from "../ui/Revealed";
import { cx } from "../ui/classes";
import { CodeBlock } from "./CodeBlock";
import { parseMarkdown, type Align, type Block, type Inline } from "./parse";

/*
  Draws Markdown from its syntax tree as React elements. No HTML string reaches the document.
  Links open outside the app: in a new tab with no opener and no referrer, or, in the desktop
  app, in the system browser through the main process.
*/

function Link({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      href={href}
      title={href}
      target="_blank"
      rel="noopener noreferrer"
      referrerPolicy="no-referrer"
      className="text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
    >
      {children}
    </a>
  );
}

interface Options {
  breaks: boolean;
  reveal: boolean;
}

function inlines(nodes: readonly Inline[], options: Options): ReactNode[] {
  const text = (value: string, key?: number) =>
    options.reveal ? <Revealed key={key} text={value} /> : value;
  return nodes.map((node, index) => {
    switch (node.type) {
      case "text":
        return text(node.value, index);
      case "break":
        return <br key={index} />;
      case "softbreak":
        return options.breaks ? <br key={index} /> : "\n";
      case "emphasis":
        return <em key={index}>{inlines(node.children, options)}</em>;
      case "strong":
        return (
          <strong key={index} className="font-semibold">
            {inlines(node.children, options)}
          </strong>
        );
      case "delete":
        return <del key={index}>{inlines(node.children, options)}</del>;
      case "code":
        return (
          <code key={index} className="rounded-sm bg-surface-2 px-1 py-px font-code text-[0.9em]">
            {text(node.value)}
          </code>
        );
      case "link":
        return (
          <Link key={index} href={node.href}>
            {inlines(node.children, options)}
          </Link>
        );
      case "image":
        return node.href ? (
          <Link key={index} href={node.href}>
            {text(node.text)}
          </Link>
        ) : (
          text(node.text, index)
        );
    }
  });
}

function plain(nodes: readonly Inline[]): string {
  return nodes
    .map((node) =>
      node.type === "text" || node.type === "code"
        ? node.value
        : node.type === "image"
          ? node.text
          : node.type === "break" || node.type === "softbreak"
            ? " "
            : plain(node.children),
    )
    .join("");
}

/** A task's box is named by the task's text. */
function taskName(children: readonly Block[]) {
  const first = children[0];
  return first?.type === "paragraph" ? plain(first.children).trim() || undefined : undefined;
}

const alignClass: Record<Exclude<Align, null>, string> = {
  left: "text-left",
  center: "text-center",
  right: "text-right",
};

const headingClass = (level: number) =>
  level <= 2 ? "text-title font-semibold" : "text-prose font-semibold";

function blocks(nodes: readonly Block[], streaming: boolean, options: Options): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.type) {
      case "paragraph":
        return node.tight ? (
          <span key={index} className="block">
            {inlines(node.children, options)}
          </span>
        ) : (
          <p key={index}>{inlines(node.children, options)}</p>
        );
      case "heading": {
        const Tag = `h${node.level}` as const;
        return (
          <Tag key={index} className={headingClass(node.level)}>
            {inlines(node.children, options)}
          </Tag>
        );
      }
      case "list": {
        const items = node.items.map((item, position) => (
          <li
            key={position}
            className={cx(
              "pl-1",
              item.checked !== null && "flex list-none items-start gap-1.5 -ml-5 pl-0",
            )}
          >
            {item.checked !== null ? (
              <span
                role="checkbox"
                aria-checked={item.checked}
                aria-readonly="true"
                aria-label={taskName(item.children)}
                className="mt-[0.3em] inline-flex shrink-0 text-muted [&_svg]:size-3.5 [&_svg]:stroke-[1.75]"
              >
                {item.checked ? <SquareCheck /> : <Square />}
              </span>
            ) : null}
            <div className="flex min-w-0 flex-col gap-1.5">
              {blocks(item.children, streaming, options)}
            </div>
          </li>
        ));
        return node.ordered ? (
          <ol key={index} start={node.start} className="flex list-decimal flex-col gap-1 pl-5">
            {items}
          </ol>
        ) : (
          <ul key={index} className="flex list-disc flex-col gap-1 pl-5">
            {items}
          </ul>
        );
      }
      case "blockquote":
        return (
          <blockquote
            key={index}
            className="flex flex-col gap-2.5 border-l-2 border-line-strong pl-3 text-muted"
          >
            {blocks(node.children, streaming, options)}
          </blockquote>
        );
      case "table":
        return (
          <div key={index} className="max-w-full overflow-x-auto">
            <table className="border-collapse wrap-normal">
              <thead className="bg-surface">
                <tr>
                  {node.head.map((cell, column) => (
                    <th
                      key={column}
                      className={cx(
                        "border border-line px-2.5 py-1 text-left font-semibold whitespace-nowrap",
                        node.align[column] && alignClass[node.align[column]],
                      )}
                    >
                      {inlines(cell, options)}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {node.rows.map((row, line) => (
                  <tr key={line}>
                    {node.head.map((_, column) => (
                      <td
                        key={column}
                        className={cx(
                          "border border-line px-2.5 py-1 align-top whitespace-nowrap",
                          node.align[column] && alignClass[node.align[column]],
                        )}
                      >
                        {inlines(row[column] ?? [], options)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        );
      case "rule":
        return <hr key={index} className="border-0 border-t border-line" />;
      case "code":
        return (
          <CodeBlock
            key={index}
            reveal={options.reveal}
            lang={node.lang}
            text={node.text}
            highlightable={node.closed || !streaming}
          />
        );
    }
  });
}

/** Markdown in the Prose role. Its text is parsed again only when it changes. */
export const Markdown = memo(function Markdown({
  text,
  streaming = false,
  breaks = false,
  reveal = false,
}: {
  text: string;
  /** Whether a line ending inside a paragraph breaks the line, as people expect when they type. */
  breaks?: boolean;
  reveal?: boolean;
  /** While true, a fenced block whose closing fence has not arrived stays without colours. */
  streaming?: boolean;
}) {
  const tree = useMemo(() => parseMarkdown(text), [text]);
  return (
    <div className="flex min-w-0 flex-col gap-2.5 text-prose wrap-anywhere">
      {blocks(tree, streaming, { breaks, reveal })}
    </div>
  );
});
