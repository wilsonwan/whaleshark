/**
 * A refusal that a method handler throws: the client gets an error with its code and message,
 * written for people. The connection logs nothing for it, because nothing failed in the server.
 */
export class MethodError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "MethodError";
    this.code = code;
  }
}
