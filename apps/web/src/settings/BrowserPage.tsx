import { useState } from "react";
import { validTemplate } from "../browser/web-address";
import { useSavedSetting } from "../saved-settings";
import { Button } from "../ui/Button";
import { Input } from "../ui/Input";
import { Select } from "../ui/Select";
import { SettingsGroup, SettingsPageBody, SettingsRow } from "./SettingsGroup";

const engines = [
  { value: "duckduckgo", label: "DuckDuckGo" },
  { value: "google", label: "Google" },
  { value: "bing", label: "Bing" },
  { value: "brave", label: "Brave Search" },
  { value: "kagi", label: "Kagi" },
  { value: "ecosia", label: "Ecosia" },
  { value: "custom", label: "Custom" },
] as const;

export function BrowserPage() {
  const [engine, choose] = useSavedSetting("browser.searchEngine");
  const [template, save] = useSavedSetting("browser.searchUrl");
  const [tooLong, setTooLong] = useState<string>();
  const value = tooLong ?? template;
  const invalid = !validTemplate(value);
  return (
    <SettingsPageBody>
      <SettingsGroup title="Search">
        <SettingsRow
          name="Search engine"
          description="Browser sends words here only when you press Enter in the address bar on this desktop."
          control={(id) => (
            <div className="flex items-center gap-2">
              <Select aria-labelledby={id} items={engines} value={engine} onValueChange={choose} />
              <Button size="small" onClick={() => choose("duckduckgo")}>
                Reset
              </Button>
            </div>
          )}
        />
        {engine === "custom" && (
          <SettingsRow
            name="Search address"
            description="Enter a full HTTP or HTTPS address without sign-in details. Use %s once for the search words."
            failure={
              invalid
                ? tooLong
                  ? "Use at most 512 characters. DuckDuckGo is being used."
                  : "Enter a valid address with one %s. DuckDuckGo is being used."
                : undefined
            }
            control={() => null}
            below={(id) => (
              <Input
                mono
                aria-labelledby={id}
                autoComplete="off"
                spellCheck={false}
                aria-invalid={invalid}
                value={value}
                placeholder="https://example.com/search?q=%s"
                onChange={(event) => {
                  const next = event.target.value;
                  setTooLong(next.length > 512 ? next : undefined);
                  save(next.length > 512 ? "" : next);
                }}
              />
            )}
          />
        )}
      </SettingsGroup>
    </SettingsPageBody>
  );
}
