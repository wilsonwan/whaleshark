import {
  gitPathSchema,
  maxSearchQueryLength,
  maxFindQueryLength,
  maxFindPaths,
  type FileEntry,
  type FilesListResult,
  type FilesReadResult,
  type FilesSearchResult,
  type SearchLine,
} from "@whaleshark/protocol";
import type { Outcome } from "../sessions/project-actions";

export type { FileEntry, FilesListResult, FilesReadResult, FilesSearchResult, SearchLine };
export { maxFindQueryLength, maxFindPaths };
export const validPath = (path: string) => gitPathSchema.safeParse(path).success;
export const validQuery = (query: string) =>
  query.length > 0 &&
  query.length <= maxSearchQueryLength * 2 &&
  !query.includes("\0") &&
  !query.includes("\r") &&
  !query.includes("\n") &&
  Array.from(query).length <= maxSearchQueryLength;

export interface SearchOptions {
  caseSensitive: boolean;
  regex: boolean;
}

export interface FilesSource {
  list(session: string, path?: string): Promise<Outcome<FilesListResult>>;
  read(
    session: string,
    path: string,
    offset: number,
    known?: string,
  ): Promise<Outcome<FilesReadResult>>;
  search(
    session: string,
    query: string,
    options: SearchOptions,
    path?: string,
  ): Promise<Outcome<FilesSearchResult>>;
}
