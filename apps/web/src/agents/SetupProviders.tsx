import { useEffect, useRef, useState } from "react";
import {
  providerApiKinds,
  setupProviderConfig,
  type Result,
  type Params,
} from "@whaleshark/protocol";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/SearchSelect";
import type { Setups } from "./runs";
import { CommonProviders, type CommonProvider } from "./SignInStart";

type Row = Result<"agents.setupProviders">["providers"][number];
interface Props {
  name: string;
  agent: string;
  canAdd: boolean;
  /** Those offered as buttons, which start the sign-in at once. */
  common?: readonly CommonProvider[];
  begin?: (id: string, key: boolean) => void;
  setups: Setups;
  disabled: boolean;
  choose: (id: string, key: boolean) => void;
  added: (id: string) => void;
}
export function SetupProviders({
  name,
  agent,
  canAdd,
  common,
  begin,
  setups,
  disabled,
  choose,
  added,
}: Props) {
  const [rows, setRows] = useState<Row[]>([]);
  const [selected, setSelected] = useState<Row>();
  const [key, setKey] = useState(false);
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [id, setId] = useState("");
  const [baseUrl, setUrl] = useState("");
  const [api, setApi] = useState<(typeof providerApiKinds)[number]>(providerApiKinds[0]);
  const [models, setModels] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(true);
  const mounted = useRef(false);
  useEffect(() => {
    mounted.current = true;
    let current = true;
    void setups.source.setupProviders({ agent, action: "list" }).then((result) => {
      if (!current) return;
      if (result.ok) setRows(result.value);
      else setError(result.failure.message);
      setBusy(false);
    });
    return () => {
      mounted.current = false;
      current = false;
    };
  }, [setups, agent]);
  function pick(row?: Row, useKey = !row?.account) {
    setSelected(row);
    setKey(useKey);
    choose(row?.id ?? "", useKey);
    setConfirm(false);
  }
  async function change(params: Params<"agents.setupProviders">) {
    setBusy(true);
    setError("");
    const result = await setups.source.setupProviders(params);
    if (!mounted.current) return;
    setBusy(false);
    if (!result.ok) return setError(result.failure.message);
    setRows(result.value);
    setAdding(false);
    if (params.action === "add") {
      pick(
        result.value.find((row) => row.id === params.provider.id),
        true,
      );
      added(params.provider.id);
    } else pick();
  }
  const config = setupProviderConfig.safeParse({
    id,
    baseUrl,
    api,
    models: models.split(",").map((value) => value.trim()),
  });
  const unknown = !rows.length && (busy || !!error);
  const offered = (common ?? []).filter(({ id }) => unknown || rows.some((row) => row.id === id));
  function start(id: string) {
    const row = rows.find((row) => row.id === id);
    begin?.(id, row ? !row.account : !!common?.find((provider) => provider.id === id)?.apiKey);
  }
  return (
    <fieldset disabled={disabled || busy} className="flex flex-col gap-2">
      {begin && !adding && offered.length > 0 && (
        <>
          <p>Which provider do you use?</p>
          <CommonProviders providers={offered} disabled={disabled || busy} choose={start} />
          <p className="pt-2">Another provider, or an API key</p>
        </>
      )}
      {adding ? (
        <>
          <label>
            Provider ID
            <Input value={id} onChange={(e) => setId(e.target.value)} maxLength={64} />
          </label>
          <label>
            Address
            <Input
              placeholder="https://example.org/v1"
              value={baseUrl}
              onChange={(e) => setUrl(e.target.value)}
              maxLength={2048}
            />
          </label>
          <Select
            aria-label="API kind"
            value={api}
            items={providerApiKinds.map((value) => ({ value, label: value }))}
            onValueChange={setApi}
          />
          <label>
            Model IDs, separated by commas
            <Input value={models} onChange={(e) => setModels(e.target.value)} />
          </label>
          <p className="text-small text-muted">
            Use an HTTP or HTTPS address without credentials. Enter up to 100 unique models. Each
            provider/model ID can have up to 100 characters.
          </p>
          <Button
            disabled={!config.success || busy || disabled}
            onClick={() => {
              if (config.success) void change({ agent, action: "add", provider: config.data });
            }}
          >
            Add and sign in with API key
          </Button>
          <Button onClick={() => setAdding(false)}>Back</Button>
        </>
      ) : (
        <>
          <Select
            aria-label="Provider"
            placeholder={busy ? "Loading providers…" : "Choose a provider"}
            aria-busy={busy}
            items={rows.map((row) => ({ value: row.id, label: row.name ?? row.id }))}
            value={selected?.id ?? null}
            disabled={disabled || busy}
            onValueChange={(value) => pick(rows.find((row) => row.id === value))}
          />
          {selected && (
            <div className="flex gap-3">
              {selected.account && (
                <label>
                  <input type="radio" checked={!key} onChange={() => pick(selected, false)} />{" "}
                  Account
                </label>
              )}
              {selected.apiKey && (
                <label>
                  <input type="radio" checked={key} onChange={() => pick(selected, true)} /> API key
                </label>
              )}
            </div>
          )}
          {confirm ? (
            <>
              <p>
                Sign out of {selected?.name ?? selected?.id} and remove its models from {name}?
              </p>
              <Button
                onClick={() => {
                  if (selected) void change({ agent, action: "remove", id: selected.id });
                }}
              >
                Sign out and remove
              </Button>
              <Button
                onClick={() => {
                  setConfirm(false);
                  choose(selected!.id, key);
                }}
              >
                Keep provider
              </Button>
            </>
          ) : (
            canAdd && (
              <div className="flex gap-2">
                <Button
                  onClick={() => {
                    pick();
                    setAdding(true);
                  }}
                >
                  Add a provider
                </Button>
                {selected?.removable && (
                  <Button
                    onClick={() => {
                      setConfirm(true);
                      choose("", false);
                    }}
                  >
                    Remove provider
                  </Button>
                )}
              </div>
            )
          )}
        </>
      )}
      {error && <p role="alert">{error}</p>}
    </fieldset>
  );
}
