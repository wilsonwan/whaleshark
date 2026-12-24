/** Puts the pieces of a dictation in one line, with a space where the next is a new word. */
export const joinPieces = (pieces: readonly string[]) =>
  pieces
    .map((piece) => piece.replace(/\p{Cc}/gu, " ").trim())
    .filter(Boolean)
    .reduce((text, piece) => text + (text && !/^\p{P}/u.test(piece) ? " " : "") + piece, "");
