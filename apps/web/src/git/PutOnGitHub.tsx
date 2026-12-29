import { errorCode, listedRepositorySchema } from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { GitHubSignInButton, useGitHubSignIn } from "../github";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { RadioGroup } from "../ui/RadioGroup";
import { Select } from "../ui/Select";
import { pushAvailability, type Moment } from "./model";
import type { GitRepository } from "./source";
import type { GitSnapshot, GitStore } from "./store";

export function PutOnGitHub({
  store,
  repository,
  moment,
  snapshot,
}: {
  store: GitStore;
  repository: GitRepository;
  moment: Moment;
  snapshot: GitSnapshot;
}) {
  const [name, setName] = useState(
    () =>
      repository.root
        .split(/[\\/]/)
        .at(-1)
        ?.replace(/[^a-zA-Z0-9._-]+/g, "-")
        .slice(0, 100) ?? "",
  );
  const [visibility, setVisibility] = useState("private");
  const [owner, setOwner] = useState("");
  const [attempt, retry] = useState(0);
  const [result, setResult] = useState<Awaited<ReturnType<GitStore["owners"]>>>();
  const signIn = useGitHubSignIn();
  useEffect(() => {
    let live = true;
    void store.owners().then((value) => {
      if (!live) return;
      setResult(value);
      if (value.ok) setOwner(value.value.owners[0]!.login);
    });
    return () => {
      live = false;
    };
  }, [store, attempt]);
  const again = () => retry(attempt + 1);
  const busy = !!snapshot.running;
  const valid = listedRepositorySchema.shape.name.safeParse(name).success;
  return (
    <div className="flex flex-col gap-2 px-3 py-2">
      {!result ? (
        <span className="text-muted">Reading owners…</span>
      ) : !result.ok ? (
        <>
          <p role="alert" className="text-error">
            {result.failure.message}
          </p>
          {signIn && result.failure.code === errorCode.forgeSignedOut && (
            <GitHubSignInButton signIn={signIn} onSignedIn={again} />
          )}
          <Button onClick={again}>Try again</Button>
        </>
      ) : (
        <>
          <div className="flex flex-col gap-1">
            <span className="text-small text-muted">Owner</span>
            <Select
              aria-label="Owner"
              items={result.value.owners.map(({ login }) => ({ label: login, value: login }))}
              value={owner}
              disabled={busy}
              onValueChange={setOwner}
            />
          </div>
          <label className="flex flex-col gap-1">
            <span className="text-small text-muted">Name</span>
            <Input value={name} disabled={busy} onChange={(event) => setName(event.target.value)} />
          </label>
          {!valid && (
            <p className="text-small text-muted">
              Use up to 100 letters, numbers, dots, dashes or underscores.
            </p>
          )}
          <RadioGroup
            aria-label="Visibility"
            disabled={busy}
            value={visibility}
            onValueChange={setVisibility}
            options={[
              { label: "Private", value: "private" },
              { label: "Public", value: "public" },
            ]}
          />
          {visibility === "public" && (
            <p className="text-small">Everyone can read all files and their history.</p>
          )}
          {snapshot.notice && (
            <p role="alert" className="text-error">
              {snapshot.notice.text}
            </p>
          )}
          <Button
            variant="primary"
            disabled={!valid || !owner || !pushAvailability(repository, moment, true).enabled}
            onClick={() =>
              void store.putOnGitHub({ owner, name, private: visibility === "private" })
            }
          >
            {busy ? "Pushing…" : "Put on GitHub"}
          </Button>
        </>
      )}
      <Button variant="quiet" disabled={busy} onClick={store.cancelCreation}>
        Cancel
      </Button>
    </div>
  );
}
