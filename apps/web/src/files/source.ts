import {
  gitPathSchema,
  maxSearchQueryLength,
  maxFindQueryLength,
  maxFindPaths,
  type FileEntry,
  type FilesFindResult,
  type FilesListResult,
  type FilesReadResult,
  type FilesSearchResult,
  type SearchLine,
} from "@whaleshark/protocol";
import type { Outcome } from "../sessions";

export type {
  FileEntry,
  FilesFindResult,
  FilesListResult,
  FilesReadResult,
  FilesSearchResult,
  SearchLine,
};
export { maxFindQueryLength, maxFindPaths };
export const validPath = (path: string) => gitPathSchema.safeParse(path).success;
export const validQuery = (query: string) =>
  query.length > 0 &&
  query.length <= maxSearchQueryLength * 2 &&
  !query.includes("\0") &&
  !query.includes("\r") &&
  !query.includes("\n") &&
  Array.from(query).length <= maxSearchQueryLength;

export const validFindQuery = (query: string) =>
  query.length <= maxFindQueryLength * 2 && Array.from(query).length <= maxFindQueryLength;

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
    linkedItem?: string,
  ): Promise<Outcome<FilesReadResult>>;
  /** The files whose path matches, best match first. */
  find(session: string, query: string, refresh?: boolean): Promise<Outcome<FilesFindResult>>;
  search(
    session: string,
    query: string,
    options: SearchOptions,
    path?: string,
  ): Promise<Outcome<FilesSearchResult>>;
  /** For each name, the path of the file it means in the session's folder, or null for none. */
  locate(session: string, names: string[]): Promise<Outcome<readonly (string | null)[]>>;
}
