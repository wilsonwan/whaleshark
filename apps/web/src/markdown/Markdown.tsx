import {
  isInsideHostFolder,
  isLinkedFilePath,
  mediaTypeFor,
  type NamedThreads,
} from "@whaleshark/protocol";
import { Square, SquareCheck } from "lucide-react";
import {
  type ComponentType,
  type MouseEvent,
  createContext,
  Fragment,
  memo,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { MenuItem } from "../ui/Menu";
import { useActionMenu } from "../ui/use-action-menu";
import { Revealed } from "../ui/Revealed";
import { SecretLock } from "../ui/SecretLock";
import { cx } from "../ui/classes";
import { ArrivingContext, ArrivingText } from "./ArrivingText";
import { CitationIcon } from "./CitationIcon";
import { Formula } from "./Formula";
import { Table } from "./Table";
import { CodeBlock } from "./CodeBlock";
import { threadOfEntry } from "./entry-thread";
import { type FileName, namedPieces } from "./file-names";
import { parseMarkdown, type Align, type Block, type Inline } from "./parse";

export const FollowAnswerLink = createContext<
  ((event: MouseEvent<HTMLAnchorElement>, href: string) => void) | null
>(null);

function Link({
  image,
  href,
  children,
  streaming,
}: {
  image?: boolean;
  streaming: boolean;
  href: string;
  children: ReactNode;
}) {
  const follow = useContext(FollowAnswerLink);
  const popup = useActionMenu();
  const [status, setStatus] = useState<string>();
  const path = new URL(href).pathname;
  const media =
    /^https?:/i.test(href) &&
    (image || mediaTypeFor(path) || /\.(?:png|jpe?g|webp|gif|svg|ico|avif|bmp)$/i.test(path));
  async function copy() {
    try {
      await navigator.clipboard.writeText(href);
      setStatus("Copied web address");
    } catch {
      setStatus("Could not copy the web address.");
    }
  }
  return (
    <>
      <a
        {...(media ? popup.events : {})}
        onClick={follow ? (event) => follow(event, href) : undefined}
        href={href}
        title={href}
        target="_blank"
        rel="noopener noreferrer"
        referrerPolicy="no-referrer"
        className="text-accent underline decoration-accent/40 underline-offset-2 hover:decoration-accent"
      >
        <CitationIcon href={href} streaming={streaming} />
        {children}
      </a>
      {media && (
        <>
          {popup.button()}
          {popup.menu(<MenuItem onClick={() => void copy()}>Copy web address</MenuItem>)}
        </>
      )}
      {status && (
        <span role="status" className="sr-only">
          {status}
        </span>
      )}
    </>
  );
}

/** A picture file that the text names. Its children are the words that stand for it. */
export interface PictureProps {
  address: string;
  name: string;
  label: string;
  children: ReactNode;
}

/** Words that name a file. Whether it exists is for the component to find out. */
export interface FileLinkProps {
  file: FileName;
  label?: string;
  preview?: boolean;
  children: ReactNode;
}

/** Words that lead to a thread of a project. Whether that has it is for the component to find out. */
export interface ThreadLinkProps {
  id: string;
  /** What stands there without the thread, when it is not the same words. */
  plain?: ReactNode;
  children: ReactNode;
}

/** Words that lead to a project. Whether the app knows it is for the component to find out. */
export interface ProjectLinkProps {
  id: string;
  /** Whether the words are only the address, so that the name of the project can stand there. */
  isBare: boolean;
  addressLength?: number | undefined;
  children: ReactNode;
}

/** Draws the links to projects in every text inside it. Without it, they are plain words. */
export const ProjectLinkContext = createContext<ComponentType<ProjectLinkProps> | undefined>(
  undefined,
);

/** A paragraph in an entry of a list that is about a thread. */
export interface ThreadEntryProps {
  id: string;
  /** Draws the paragraph, with classes that say how the thread is. */
  draw: (className?: string) => ReactNode;
}

interface Preview extends FileName {
  nested?: true;
}

interface Options {
  ProjectLink: ComponentType<ProjectLinkProps> | undefined;
  ThreadLink: ComponentType<ThreadLinkProps> | undefined;
  ThreadEntry: ComponentType<ThreadEntryProps> | undefined;
  /** The thread that the entry around these blocks is about. */
  about?: string;
  previews?: Map<string, Preview>;
  sessionFolder: string | null;
  FileLink: ComponentType<FileLinkProps> | undefined;
  Picture: ComponentType<PictureProps> | undefined;
  secretMarks?: boolean;
  breaks: boolean;
  reveal: boolean;
  streaming: boolean;
}

function inlines(
  nodes: readonly Inline[],
  options: Options,
  files: "all" | "session" | "none" = "all",
): ReactNode[] {
  const FileLink = files === "none" ? undefined : options.FileLink;
  const allowed = (name: string) =>
    files === "all" ||
    !isLinkedFilePath(name) ||
    (options.sessionFolder !== null && isInsideHostFolder(name, options.sessionFolder));
  const words = (value: string, key?: number) =>
    options.reveal ? <Revealed key={key} text={value} /> : value;
  const text = (value: string, key?: number, code = false) => {
    if (options.secretMarks && value.includes("🔒"))
      return (
        <Fragment key={key}>
          {value.split(/(🔒\$?[A-Za-z_][A-Za-z0-9_]{0,127})/gu).map((part, i) =>
            i % 2 ? (
              <span
                key={i}
                className="rounded-mark bg-green-500/20 text-green-700 dark:text-green-300"
              >
                <SecretLock />
                {part}
              </span>
            ) : (
              words(part, i)
            ),
          )}
        </Fragment>
      );
    if (!FileLink) return words(value, key);
    const pieces = namedPieces(value, code);
    for (const piece of pieces) {
      const { file } = piece;
      if (file && !allowed(file.name)) delete piece.file;
      else if (file && mediaTypeFor(file.name)) options.previews?.set(file.name, file);
    }
    if (!pieces.some(({ file }) => file)) return words(value, key);
    return (
      <Fragment key={key}>
        {pieces.map((piece, at) =>
          piece.file ? (
            <FileLink key={at} file={piece.file}>
              {words(piece.text)}
            </FileLink>
          ) : (
            words(piece.text, at)
          ),
        )}
      </Fragment>
    );
  };
  return nodes.map((node, index) => {
    switch (node.type) {
      case "text":
        return options.streaming ? (
          <ArrivingText key={index} text={node.value} />
        ) : (
          text(node.value, index)
        );
      case "formula":
        return <Formula key={index} value={node.value} display={node.display} />;
      case "break":
        return <br key={index} />;
      case "softbreak":
        return options.breaks ? <br key={index} /> : "\n";
      case "emphasis":
        return <em key={index}>{inlines(node.children, options, files)}</em>;
      case "strong":
        return (
          <strong key={index} className="font-semibold">
            {inlines(node.children, options, files)}
          </strong>
        );
      case "delete":
        return <del key={index}>{inlines(node.children, options, files)}</del>;
      case "code":
        return (
          <code key={index} className="rounded-mark bg-control px-1 py-px font-code text-[0.9em]">
            {text(node.value, undefined, true)}
          </code>
        );
      case "caption": {
        const mode = files === "none" ? "none" : "session";
        return <Fragment key={index}>{inlines(node.children, options, mode)}</Fragment>;
      }
      case "link":
        return (
          <Link streaming={options.streaming} key={index} href={node.href}>
            {inlines(node.children, options, "none")}
          </Link>
        );
      case "thread": {
        const { ThreadLink } = options;
        const children = inlines(node.children, options, "none");
        const plain = node.isNamed ? <>@{children}</> : children;
        return ThreadLink ? (
          <ThreadLink key={index} id={node.id} plain={plain}>
            {children}
          </ThreadLink>
        ) : (
          <Fragment key={index}>{plain}</Fragment>
        );
      }
      case "project": {
        const { ProjectLink } = options;
        const children = inlines(node.children, options, "none");
        return ProjectLink ? (
          <ProjectLink
            key={index}
            id={node.id}
            isBare={node.isBare}
            addressLength={node.isBare ? plain(node.children).length : undefined}
          >
            {children}
          </ProjectLink>
        ) : (
          <Fragment key={index}>{children}</Fragment>
        );
      }
      case "file": {
        const children = inlines(node.children, options, "none");
        if (!allowed(node.file.name)) return <Fragment key={index}>{children}</Fragment>;
        if (!FileLink) {
          const { previews } = options;
          if (options.FileLink && mediaTypeFor(node.file.name) && !previews?.has(node.file.name))
            previews?.set(node.file.name, { ...node.file, nested: true });
          return <Fragment key={index}>{children}</Fragment>;
        }
        if (mediaTypeFor(node.file.name)) options.previews?.set(node.file.name, node.file);
        return (
          <FileLink key={index} file={node.file} label={plain(node.children)}>
            {children}
          </FileLink>
        );
      }
      case "image":
        return (
          <Link image streaming={options.streaming} key={index} href={node.href}>
            {words(node.text)}
          </Link>
        );
      case "picture": {
        const { Picture } = options;
        return Picture ? (
          <Picture key={index} address={node.address} name={node.name} label={node.text}>
            {words(node.text)}
          </Picture>
        ) : (
          words(node.text, index)
        );
      }
    }
  });
}

function plain(nodes: readonly Inline[], newline = " "): string {
  return nodes
    .map((node) =>
      node.type === "formula" || node.type === "text" || node.type === "code"
        ? node.value
        : node.type === "image" || node.type === "picture"
          ? node.text
          : node.type === "break" || node.type === "softbreak"
            ? newline
            : plain(node.children, newline),
    )
    .join("");
}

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

function withPreviews(
  nodes: readonly Inline[],
  options: Options,
  wrap: (content: ReactNode) => ReactNode = (content) => content,
) {
  const previews = new Map<string, Preview>();
  const content = inlines(nodes, { ...options, previews });
  const { FileLink } = options;
  return (
    <>
      {wrap(content)}
      {FileLink &&
        Array.from(previews.values(), (file) => (
          <Fragment key={file.name}>
            {file.nested && <FileLink file={file}>{file.name}</FileLink>}
            <FileLink file={file} preview>
              {null}
            </FileLink>
          </Fragment>
        ))}
    </>
  );
}

function blocks(nodes: readonly Block[], options: Options): ReactNode[] {
  return nodes.map((node, index) => {
    switch (node.type) {
      case "paragraph":
      case "heading": {
        const Tag =
          node.type === "heading" ? (`h${node.level}` as const) : node.tight ? "span" : "p";
        const style =
          node.type === "heading" ? headingClass(node.level) : node.tight ? "block" : undefined;
        const { about, ThreadEntry } = options;
        return (
          <Fragment key={index}>
            {withPreviews(node.children, options, (content) => {
              const draw = (className?: string) => (
                <Tag data-leaf className={cx(style, className)}>
                  {content}
                </Tag>
              );
              return ThreadEntry && about !== undefined ? (
                <ThreadEntry id={about} draw={draw} />
              ) : (
                draw()
              );
            })}
          </Fragment>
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
              {blocks(item.children, { ...options, about: threadOfEntry(item.children) })}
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
            {blocks(node.children, options)}
          </blockquote>
        );
      case "table":
        return (
          <Table
            key={index}
            source={node.source}
            rows={[node.head, ...node.rows].map((row) =>
              node.head.map((_, column) => plain(row[column] ?? [], "\n")),
            )}
          >
            <thead className="bg-fill text-small text-muted">
              <tr data-leaf>
                {node.head.map((cell, column) => (
                  <th
                    key={column}
                    className={cx(
                      "px-3.5 py-2 text-left font-normal whitespace-nowrap",
                      node.align[column] && alignClass[node.align[column]],
                    )}
                  >
                    {withPreviews(cell, options)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {node.rows.map((row, line) => (
                <tr key={line} data-leaf>
                  {node.head.map((_, column) => (
                    <td
                      key={column}
                      className={cx(
                        "border-t border-line px-3.5 py-2 align-top whitespace-nowrap last:pr-11",
                        node.align[column] && alignClass[node.align[column]],
                      )}
                    >
                      {withPreviews(row[column] ?? [], options)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </Table>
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
            highlightable={node.closed || !options.streaming}
          />
        );
    }
  });
}

/** A text no longer than this, in characters, has only just begun when it is first drawn. */
const firstWords = 80;

export const Markdown = memo(function Markdown({
  text,
  streaming = false,
  formulas = false,
  breaks = false,
  secretMarks = false,
  reveal = false,
  names,
  Picture,
  FileLink,
  sessionFolder = null,
  ThreadLink,
  ThreadEntry,
}: {
  text: string;
  formulas?: boolean;
  /** Whether a line ending inside a paragraph breaks the line, as people expect when they type. */
  breaks?: boolean;
  secretMarks?: boolean;
  reveal?: boolean;
  /** The threads that the text names with "@". */
  names?: NamedThreads | undefined;
  /** While true, a fenced block whose closing fence has not arrived stays without colours. */
  streaming?: boolean;
  /** Draws the picture files that the text names. Without it, their words stand there. */
  Picture?: ComponentType<PictureProps>;
  /** Draws the words that may name a file. Without it, they are plain words. */
  FileLink?: ComponentType<FileLinkProps>;
  sessionFolder?: string | null;
  /** Draws the words that lead to a thread. Without it, they are plain words. */
  ThreadLink?: ComponentType<ThreadLinkProps>;
  /** Draws the paragraphs of a list entry that is about one thread. Without it, as any other. */
  ThreadEntry?: ComponentType<ThreadEntryProps>;
}) {
  const tree = useMemo(
    () => parseMarkdown(text, formulas, streaming, names),
    [text, formulas, streaming, names],
  );
  const ProjectLink = useContext(ProjectLinkContext);
  const [arriving, setArriving] = useState(text.length <= firstWords);
  useEffect(() => setArriving(true), []);
  return (
    <ArrivingContext.Provider value={arriving}>
      <div className="flex min-w-0 flex-col gap-2.5 text-prose wrap-anywhere">
        {blocks(tree, {
          breaks,
          secretMarks,
          reveal,
          streaming: streaming && !reveal,
          Picture,
          FileLink,
          sessionFolder,
          ThreadLink,
          ThreadEntry,
          ProjectLink,
        })}
      </div>
    </ArrivingContext.Provider>
  );
});
