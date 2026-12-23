const shownCharacters = 16 * 1024;

export interface StepResult {
  status: number | null;
  stdout?: string | Buffer;
  stderr?: string | Buffer;
  error?: Error;
}

export type StepFailure = (message: string, result: StepResult) => Error;

/** Whether what Gradle wrote to stderr tells of a download that may succeed when it runs again. */
export function failedDownload(stderr: string) {
  if (
    /verification failed|verification of gradle distribution failed|compilation (?:error|failed)|lint found errors|there were failing tests/i.test(
      stderr,
    )
  )
    return false;
  if (/Plugin Repositories \(could not resolve plugin artifact/i.test(stderr)) return true;
  const download =
    /could not (?:GET|HEAD|download|get resource)|downloading from https?:|for URL: https?:|org\.gradle\.wrapper\.Download\b/i;
  const transient =
    /(?:status code|HTTP response code:) (?:408|429|5\d\d)\b|connection (?:refused|reset)|timed? out|\btimeout\b|SocketTimeoutException/i;
  return download.test(stderr) && transient.test(stderr);
}

/** Repeats nothing the step wrote, so it is the one for a step that holds a real password or key. */
export const silentFailure: StepFailure = (message, { stderr }) =>
  new Error(
    failedDownload(stderr?.toString() ?? "")
      ? `${message} A download failed. Run the job again.`
      : message,
  );

/** Repeats the end of what the step wrote. Only for a step that is given no real password or key. */
export const shownFailure: StepFailure = (message, result) => {
  const output = [result.stdout, result.stderr, result.error?.message]
    .map((text) => text?.toString().trim())
    .filter(Boolean)
    .join("\n")
    .slice(-shownCharacters);
  const summary = silentFailure(message, result).message;
  return new Error(output ? `The end of the output:\n${output}\n\n${summary}` : summary);
};
