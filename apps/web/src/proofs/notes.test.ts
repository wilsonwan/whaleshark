import { expect, test } from "vite-plus/test";
import cases from "./notes-cases.json";
import { notesIn, notesMessage, type ProofNote } from "./notes";

test.each(cases)("the notes on $title become a message that reads back", (each) => {
  const message = notesMessage(each.title, each.notes as ProofNote[], each.hasPictures);
  expect(message).toBe(each.message);
  expect(notesIn(message)).toEqual({ title: each.title, notes: each.sent });
});

test.each([
  "Notes on the meeting",
  "Notes on “Pairing”",
  "Notes on “Pairing”\n\nThey come later.",
  "Look at this:\nNotes on “Pairing”\n\n1. (at 0:11, 1% from the left and 1% from the top)\nNo",
])("a message that a person wrote is no list of notes: %j", (text) => {
  expect(notesIn(text)).toBeNull();
});
