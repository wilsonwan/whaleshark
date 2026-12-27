import { tooLong, withUploadSlot } from "../composer";
import { appFailures, type Delivery, type SessionSource } from "../sessions";
import { begin } from "../update";
import { markedPicture } from "./marked-picture";
import { notesMessage } from "./notes";
import type { Review } from "./reviews";

export const notesChanged = "The notes changed in another window. Check them and try again.";

/** Sends all notes as one message. Gives why that did not work, or null. */
export async function sendNotes(
  source: SessionSource,
  { session, title, review }: { session: string; title: string; review: Review },
  { delivery, takesPictures }: { delivery: Delivery; takesPictures: boolean },
): Promise<string | null> {
  const written = review.written();
  const text = notesMessage(title, written, takesPictures);
  const long = tooLong(text);
  if (long) return long;
  const finished = begin("upload");
  if (!finished) return "Whaleshark will restart to finish updating.";
  try {
    const pictures: string[] = [];
    if (takesPictures)
      for (const [index, note] of written.entries()) {
        const file = await markedPicture(note, index + 1);
        const bytes = new Uint8Array(await file.arrayBuffer());
        const { signal } = new AbortController();
        const upload = await withUploadSlot(source, signal, () =>
          source.upload(file.name, bytes, signal),
        );
        if (!upload.ok) return upload.failure.message;
        pictures.push(upload.value.id);
      }
    if (review.refresh()) return notesChanged;
    const marks = JSON.stringify(written.map(({ id, text, element }) => [id, text, element]));
    const outcome = await review.reply.send(source, session, text, delivery, pictures, marks);
    return outcome.ok ? null : outcome.failure.message;
  } catch {
    return appFailures.connection_lost;
  } finally {
    finished();
  }
}
