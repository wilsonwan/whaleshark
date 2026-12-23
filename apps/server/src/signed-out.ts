const signedOutWords = [
  /\b(?:not|no longer) (?:logged|signed) in\b/iu,
  /\b(?:log|sign) in again\b/iu,
  /\b(?:run|use) \/login\b/iu,
  /\bno api key (?:found|provided|set)\b/iu,
  /\b(?:invalid|incorrect|missing) (?:x-)?api[ -]?key\b/iu,
  /\bauthentication(?:[ _](?:error|failed|required)|error)\b/iu,
  /^(?:api error: )?401\b/iu,
  /\b401 unauthorized\b/iu,
];

/** Whether an agent's own words for a failed turn say that no one is signed in to it. */
export function saysSignedOut(words: string): boolean {
  return signedOutWords.some((pattern) => pattern.test(words));
}

/** Whether the words are Whaleshark's and not the agent's. */
export function isOurOwn(words: string, name: string): boolean {
  return words.startsWith(`You are not signed in to ${name}.`);
}

export function signedOutError(name: string): string {
  return `You are not signed in to ${name}. Sign in to ${name}, then send the message again.`;
}
