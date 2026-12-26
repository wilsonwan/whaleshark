import { maxForgeCommentLength } from "@whaleshark/protocol";
import { useState } from "react";
import { Markdown } from "../markdown";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { RadioGroup } from "../ui/RadioGroup";
import { Revealed } from "../ui/Revealed";
import { Marks, type FieldProps } from "./FieldText";
import { Metadata } from "./Metadata";
import { filterFor } from "./Filters";
import { repositoryKey } from "./navigation";
import { useRead } from "./reads";
import type { Reply } from "./source";
import { cx, fieldLook } from "../ui/classes";

function Remaining({ text, limit }: { text: string; limit: number }) {
  const left = limit - Array.from(text).length;
  return left <= 1000 ? (
    <p role="status">
      {Math.abs(left)} {Math.abs(left) === 1 ? "character" : "characters"}{" "}
      {left < 0 ? "over the limit" : "remaining"}
    </p>
  ) : null;
}

function Related({
  label,
  draft,
  repository,
  change,
  issue,
  mismatch: invalidate,
}: FieldProps & { label: string }) {
  const [query, setQuery] = useState("");
  const [page, show] = useState<Reply<"issues">>();
  const [mismatch, setMismatch] = useState(false);
  const search = useRead();
  const filter = filterFor("issues", { state: "all", query });
  function find(cursor?: string) {
    if (filter?.tab !== "issues") return;
    setMismatch(false);
    search.read(
      (forge) => forge.issues({ filter: filter.value, ...(cursor && { cursor }) }),
      (result) => {
        if (repositoryKey(result.repository) !== repositoryKey(repository)) {
          show(undefined);
          invalidate?.();
          setMismatch(true);
        } else show(result);
      },
    );
  }
  return (
    <fieldset className="flex flex-col items-start gap-1">
      <legend>{label}</legend>
      {draft.related && (
        <p>
          #{draft.related}{" "}
          <Button onClick={() => change({ ...draft, related: "" })}>
            Clear {label.toLowerCase()}
          </Button>
        </p>
      )}
      <Input
        aria-label={label}
        placeholder="Search issues"
        value={query}
        onChange={(event) => {
          search.cancel();
          setMismatch(false);
          show(undefined);
          setQuery(event.currentTarget.value);
        }}
      />
      <Marks value={query} />
      {!filter && <p role="status">Search on one line of at most 256 characters without NUL.</p>}
      <Button disabled={!filter || search.busy} onClick={() => find()}>
        Search issues
      </Button>
      {search.status}
      {mismatch && <p role="status">The repository changed. Load again.</p>}
      {page && (
        <div className="flex max-h-48 flex-col items-start gap-1 overflow-auto">
          {page.items.length === 0 && <p>No matching issues.</p>}
          {page.items.map((row) => (
            <Button
              key={row.number}
              disabled={row.number === issue?.number}
              onClick={() => change({ ...draft, related: String(row.number) })}
            >
              <Revealed controls text={"#" + row.number + " " + row.title} />
            </Button>
          ))}
          {page.next && (
            <Button disabled={search.busy} onClick={() => find(page.next!)}>
              Next issues
            </Button>
          )}
          {page.capped && <p>Narrow the search to see other issues.</p>}
        </div>
      )}
    </fieldset>
  );
}

export function Fields(props: FieldProps) {
  const { form, draft, change, issue } = props;

  const create = form === "createIssue";
  const edit = form === "editIssue";
  const close = form === "setIssueState";
  const canComment = issue?.viewer.canComment;
  const comment = form === "addComment" || (close && (canComment || !!draft.body));
  const cut = edit && issue?.cut;
  return (
    <>
      {(create || edit) && (
        <TitleField title={draft.title} change={(title) => change({ ...draft, title })} />
      )}
      {close && (
        <>
          <RadioGroup
            aria-label="Reason"
            value={draft.reason}
            options={[
              { value: "completed", label: "Completed" },
              { value: "not-planned", label: "Not planned" },
              { value: "duplicate", label: "Duplicate" },
            ]}
            onValueChange={(reason) => change({ ...draft, reason })}
          />
          {draft.reason === "duplicate" && <Related {...props} label="Original issue" />}
          {canComment ? (
            <p>Any optional comment posts before the issue closes.</p>
          ) : (
            <>
              <p>Comments are unavailable. You can close without a comment.</p>
              {draft.body && (
                <Button onClick={() => change({ ...draft, body: "" })}>Clear comment</Button>
              )}
            </>
          )}
        </>
      )}
      {(create || edit || comment) && (
        <BodyField
          body={draft.body}
          comment={comment}
          cut={cut}
          readOnly={cut || (comment && !canComment)}
          change={(body) => change({ ...draft, body })}
        />
      )}
      {(create || form === "setLabels" || form === "setAssignees" || form === "setMilestone") && (
        <Metadata {...props} />
      )}
      {create && <Related {...props} label="Sub-issue of" />}
      {form === "addSubIssue" && <Related {...props} label="Child issue" />}
    </>
  );
}

export function BodyField({
  body,
  comment,
  cut,
  readOnly,
  label = comment ? "Comment" : "Body",
  change,
}: {
  body: string;
  comment: boolean;
  cut?: boolean;
  readOnly?: boolean;
  label?: string;
  change: (body: string) => void;
}) {
  const [preview, setPreview] = useState(false);
  return (
    <>
      {comment && <p>Whaleshark adds a line saying this was sent from Whaleshark.</p>}
      <div className="flex gap-1">
        <Button aria-pressed={!preview} onClick={() => setPreview(false)}>
          Write
        </Button>
        <Button aria-pressed={preview} onClick={() => setPreview(true)}>
          Preview
        </Button>
      </div>
      {cut && <p>The body was cut short. Only the title can be edited.</p>}
      {preview ? (
        <Markdown text={body} reveal />
      ) : (
        <>
          <label>
            {label}
            <textarea
              className={cx(fieldLook, "w-full px-3 py-2")}
              rows={5}
              aria-label={label}
              readOnly={readOnly}
              value={body}
              onChange={(e) => change(e.currentTarget.value)}
            />
          </label>
          <Marks value={body} />
        </>
      )}
      <Remaining text={body} limit={comment ? maxForgeCommentLength : 65536} />
    </>
  );
}

export function TitleField({
  title,
  change,
  readOnly,
}: {
  title: string;
  readOnly?: boolean;
  change: (title: string) => void;
}) {
  return (
    <>
      <label>
        Title
        <Input
          aria-label="Title"
          readOnly={readOnly}
          value={title}
          onChange={(e) => change(e.currentTarget.value)}
        />
      </label>
      <Marks value={title} />
      <Remaining text={title} limit={256} />
    </>
  );
}
