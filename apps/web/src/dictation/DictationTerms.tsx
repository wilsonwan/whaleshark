import type { CloudProvider } from "@whaleshark/protocol";
import { providerNames } from "./display";

/** What a person allows when their dictation goes to a cloud service. */
export function DictationTerms({
  provider,
  address,
  machine,
  keySet,
}: {
  provider: CloudProvider;
  /** Of a custom service. */
  address?: string | undefined;
  /** The connection's name, as used in a sentence. */
  machine: string;
  keySet: boolean;
}) {
  const name = providerNames[provider];
  return (
    <>
      <p>
        When you dictate with {name}, {machine} sends your recorded audio and the words of your word
        list to {name} to be transcribed, with the key saved on {machine}. {name}'s own terms apply
        to what it receives. Silence is removed first. No audio or word list is sent until you
        dictate.
      </p>
      {address && (
        <>
          <p className="font-code whitespace-pre-wrap wrap-anywhere">{address}</p>
          {keySet && <p>The saved Custom key will be sent to this address when dictating.</p>}
        </>
      )}
    </>
  );
}
