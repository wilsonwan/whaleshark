import { FolderSearch, RefreshCw } from "lucide-react";
import { useState } from "react";
import { repositoryAddress } from "@whaleshark/protocol";
import { GitHubSignInHost, GitHubStep, usePlaces } from "../github";
import {
  cloneRepository,
  matchingByName,
  ProjectIcon,
  readingOf,
  repositoryLabel,
  useOffersRepositories,
  useProjectOf,
  useRepositories,
} from "../projects";
import { ready, useClones, useConnection, useSource, type Project } from "../sessions";
import { GitHubMark } from "../ui/GitHubMark";
import { IconButton } from "../ui/IconButton";
import { Row } from "../ui/Row";
import { ChoiceList, type ChoiceRow } from "./ChoiceList";
import { Failure } from "./rows";

const mostRows = 50;

function Note({ children }: { children: string | null }) {
  return (
    <p role="status" className="px-2.5 py-1 text-small text-muted empty:hidden">
      {children}
    </p>
  );
}

/** The folders of a computer that a form does not have yet, and the way to any other. */
export function FolderChoice({
  projects,
  onFolder,
  onFind,
}: {
  projects: readonly Project[];
  onFolder: (project: string) => void;
  onFind: () => void;
}) {
  const [text, setText] = useState("");
  const live = ready(useConnection());
  const entries = projects.map(({ id, name, path }) => ({ id, name, shown: path }));
  const found = text.trim() ? matchingByName(entries, text) : entries;
  const rows = found.slice(0, mostRows).map(({ id, name, shown }): ChoiceRow => ({
    key: id,
    icon: <ProjectIcon own project={id} name={name} />,
    title: name,
    detail: shown,
    onChoose: () => onFolder(id),
  }));
  return (
    <ChoiceList label="Search folders" text={text} onText={setText} rows={rows}>
      <Note>
        {found.length > mostRows
          ? "Not every folder is shown. Type more of the name."
          : text.trim() && !found.length
            ? "No folder has that name."
            : null}
      </Note>
      <div data-choice>
        <Row
          icon={<FolderSearch />}
          title="Find, make or clone another folder…"
          disabled={!live}
          onClick={onFind}
        />
      </div>
    </ChoiceList>
  );
}

/** The repositories of the person on GitHub. One that is not on the computer yet is cloned. */
export function RepositoryChoice({
  taken,
  cloning,
  onFolder,
  onClone,
}: {
  /** The folders that the form has. */
  taken: readonly string[];
  /** The names of the repositories that are on their way to the form. */
  cloning: readonly string[];
  onFolder: (project: string) => void;
  onClone: (id: string, label: string) => void;
}) {
  const source = useSource();
  const [text, setText] = useState("");
  const live = ready(useConnection());
  const query = text.trim();
  const read = useRepositories(live, query);
  const projectOf = useProjectOf(live);
  const { clones, current } = useClones();
  const serverChooses = useOffersRepositories();
  const { terminal } = usePlaces(source.machineId ?? "local");
  const [isBusy, setBusy] = useState(false);
  const [failure, setFailure] = useState("");
  const running = new Set([
    ...cloning,
    ...clones.flatMap(({ state, url }) => {
      const from = state === "running" ? repositoryAddress(url) : null;
      return from && "label" in from ? [from.label.toLowerCase()] : [];
    }),
  ]);

  async function clone(label: string, name: string) {
    setBusy(true);
    setFailure("");
    const begun = await cloneRepository(
      source,
      { url: `https://github.com/${label}.git`, name },
      { serverChooses, isForForm: true },
    );
    setBusy(false);
    if (begun.ok) onClone(begun.value, label);
    else setFailure(begun.failure.message);
  }

  const rows = read.repositories.slice(0, mostRows).map((repository): ChoiceRow => {
    const label = repositoryLabel(repository);
    const project = projectOf(repository);
    const isTaken = project !== undefined && taken.includes(project);
    const isCloning = project === undefined && running.has(label.toLowerCase());
    return {
      key: label,
      icon: <GitHubMark />,
      title: label,
      detail: repository.description,
      end: isTaken
        ? "Added"
        : isCloning
          ? "Cloning…"
          : project === undefined && repository.private
            ? "Private"
            : undefined,
      disabled: !live || isBusy || isTaken || isCloning || (project === undefined && !current),
      onChoose: () =>
        project === undefined ? void clone(label, repository.name) : onFolder(project),
    };
  });
  const { refusal } = read;
  const isReading = !refusal && (read.loading || read.searching);
  const problem = failure || read.problem?.message;
  return (
    <GitHubSignInHost>
      <ChoiceList
        label="Search your repositories"
        text={text}
        onText={(next) => {
          setText(next);
          setFailure("");
        }}
        rows={refusal ? [] : rows}
        beside={
          <IconButton
            label="Read the list again"
            icon={<RefreshCw />}
            disabled={!live || isReading}
            focusableWhenDisabled
            onClick={() => read.read()}
          />
        }
      >
        <Note>
          {!live
            ? "This computer is not connected."
            : isReading
              ? "Reading your repositories…"
              : refusal || problem
                ? null
                : !rows.length
                  ? query
                    ? "No repository of yours has that name."
                    : "You have no repositories on GitHub."
                  : !read.complete || read.repositories.length > mostRows
                    ? "Not every repository is shown. Type more of the name."
                    : null}
        </Note>
        {problem && (
          <div className="px-2.5">
            <Failure>{problem}</Failure>
          </div>
        )}
        {refusal && (
          <div className="px-2.5 py-1">
            <GitHubStep reading={readingOf(refusal)} place={terminal} check={() => read.read()} />
          </div>
        )}
      </ChoiceList>
    </GitHubSignInHost>
  );
}
