import type { Failure, Outcome } from "../sessions";
import { OpenFile, lineHeight } from "./document";
import { type LocatorState, NamedFiles } from "./named";
import {
  validFindQuery,
  validQuery,
  type FilesSource,
  type FilesFindResult,
  type FilesListResult,
  type FilesSearchResult,
  type SearchLine,
  type SearchOptions,
} from "./source";

interface Folder {
  listing?: FilesListResult;
  loading: boolean;
  failure?: Failure;
}

class Transfer {
  #busy = false;
  #waiting?: { start: () => Promise<void>; skip: () => void };

  run(work: () => Promise<void>) {
    return new Promise<void>((resolve, reject) => {
      this.#waiting?.skip();
      this.#waiting = {
        start: () => work().then(resolve, reject),
        skip: resolve,
      };
      if (!this.#busy) {
        this.#busy = true;
        void Promise.resolve().then(async () => {
          while (this.#waiting) {
            const next = this.#waiting;
            this.#waiting = undefined;
            await next.start();
          }
          this.#busy = false;
        });
      }
    });
  }
}

export class Transfers {
  readonly listings = new Transfer();
  readonly reads = new Transfer();
  #large?: OpenFile;

  /** Makes this the only file that is held beyond its beginning. */
  hold(file: OpenFile) {
    if (this.#large !== file) this.#large?.release();
    this.#large = file;
  }
  drop(file: OpenFile | undefined) {
    if (this.#large === file) this.#large = undefined;
  }
}

export class FilesStore {
  readonly source: FilesSource;
  readonly session: string;
  readonly #transfers: Transfers;
  readonly #names = new WeakMap<object, { folder: string | null; files: NamedFiles }>();
  readonly #locator: LocatorState = { connection: null };
  readonly folders = new Map<string, Folder>();
  readonly expanded = new Set<string>();
  active = "";
  treeScroll = 0;
  file?: OpenFile;
  query = "";
  options: SearchOptions = { caseSensitive: false, regex: false };
  results?: Outcome<FilesSearchResult>;
  /** The files whose name matches. Those of the text before stay until the new ones are known. */
  found?: Outcome<FilesFindResult>;
  #findPending: false | "cached" | "fresh" = false;
  #refreshPending = false;
  #searchId = 0;
  #searchAt = 0;
  #delay?: ReturnType<typeof setTimeout>;
  #attached = false;
  #epoch = 0;
  #refreshing = false;
  #check?: Promise<void>;
  #foldersToList = new Set<string>();
  #listing?: Promise<void>;
  #again = false;
  /** Tells one loading of the rest of a file from the next. */
  #loading?: object;
  #revision = 0;
  #listeners = new Set<() => void>();

  constructor(source: FilesSource, session: string, transfers: Transfers) {
    this.source = source;
    this.session = session;
    this.#transfers = transfers;
  }
  namedFiles(reply: object, folder: string | null) {
    const saved = this.#names.get(reply);
    if (saved) {
      saved.folder ??= folder;
      if (folder === null || saved.folder === folder) return saved.files;
    }
    const files = new NamedFiles((names) => this.source.locate(this.session, names), this.#locator);
    this.#names.set(reply, { folder, files });
    return files;
  }
  subscribe = (listener: () => void) => {
    this.#listeners.add(listener);
    return () => {
      this.#listeners.delete(listener);
    };
  };
  snapshot = () => this.#revision;
  #publish() {
    this.#revision++;
    for (const listener of this.#listeners) listener();
  }
  attach(view: "pane" | "file" = "pane") {
    this.#attached = true;
    if (view === "file") {
      if (this.file?.linkedItem && this.file.version !== undefined)
        this.#check = this.#read(this.file, true);
      else this.more();
    } else {
      this.#refreshFiles();
      if (this.#refreshPending) this.#resumeSearch();
      else if (!this.results || this.#findPending) this.#scheduleSearch();
      window.addEventListener("focus", this.refresh);
    }
    return () => {
      window.removeEventListener("focus", this.refresh);
      this.#attached = false;
      this.#epoch++;
      this.#foldersToList.clear();
      this.#listing = undefined;
      this.#again = this.#refreshing = false;
      this.#searchId++;
      clearTimeout(this.#delay);
      this.#loading = undefined;
      if (this.file) {
        this.file.pending = 0;
        this.file.stop();
      }
      for (const folder of this.folders.values()) folder.loading = false;
    };
  }
  refresh = () => {
    if (this.file?.linkedItem) {
      if (this.#attached && !this.file.loading) this.#check = this.#read(this.file, true);
      return;
    }
    if (validQuery(this.query)) {
      clearTimeout(this.#delay);
      this.#refreshPending = true;
      this.#findPending = validFindQuery(this.query) && "fresh";
      this.#publish();
      if (this.#attached) this.#resumeSearch();
    }
    this.#refreshFiles();
  };
  #refreshFiles() {
    if (!this.#attached) return;
    if (this.#refreshing) {
      this.#again = true;
      return;
    }
    this.#refreshing = true;
    const epoch = this.#epoch;
    for (const path of this.folders.keys())
      if (path && !this.expanded.has(path)) this.folders.delete(path);
    this.#foldersToList.clear();
    const listings = this.#queueListings(["", ...this.expanded]);
    this.#check = this.file && this.#read(this.file, true);
    void Promise.all([listings, this.#check]).then(() => {
      if (epoch !== this.#epoch) return;
      this.#refreshing = false;
      if (this.#again) {
        this.#again = false;
        this.#refreshFiles();
      }
    });
  }
  list(path: string) {
    if (this.#attached) return this.#queueListings([path]);
  }
  #queueListings(paths: string[]) {
    for (const path of paths) {
      this.folders.set(path, { listing: this.folders.get(path)?.listing, loading: true });
      this.#foldersToList.add(path);
    }
    this.#publish();
    const epoch = this.#epoch;
    this.#listing ??= this.#transfers.listings.run(() => this.#listFolders(epoch));
    return this.#listing;
  }
  async #listFolders(epoch: number) {
    if (epoch !== this.#epoch) return;
    for (const path of this.#foldersToList) {
      this.#foldersToList.delete(path);
      const folder = this.folders.get(path)!;
      const result = await this.source.list(this.session, path);
      if (epoch !== this.#epoch) return;
      if (this.folders.get(path) !== folder) continue;
      folder.loading = false;
      if (result.ok) {
        folder.listing = result.value;
        if (!result.value.truncated) this.#prune(path, result.value);
      } else folder.failure = result.failure;
      this.#publish();
    }
    this.#listing = undefined;
  }
  #prune(path: string, listing: FilesListResult) {
    const prefix = path ? path + "/" : "";
    const names = new Set(listing.entries.filter((e) => e.kind === "folder").map((e) => e.name));
    for (const child of this.expanded) {
      if (child.startsWith(prefix) && !names.has(child.slice(prefix.length).split("/")[0])) {
        this.expanded.delete(child);
        this.folders.delete(child);
        this.#foldersToList.delete(child);
      }
    }
  }
  toggle(path: string) {
    if (this.expanded.has(path)) {
      for (const child of this.expanded)
        if (child === path || child.startsWith(path + "/")) {
          this.expanded.delete(child);
          this.#foldersToList.delete(child);
          const folder = this.folders.get(child);
          if (folder?.loading) {
            if (folder.listing)
              this.folders.set(child, { listing: folder.listing, loading: false });
            else this.folders.delete(child);
          }
        }
    } else {
      this.expanded.add(path);
      if (!this.folders.has(path)) void this.list(path);
    }
    this.#publish();
  }
  reveal(path: string, folder = false) {
    const parts = path.split("/");
    if (!folder) parts.pop();
    let parent = "";
    for (const part of parts) {
      if (!part) break;
      parent = parent ? parent + "/" + part : part;
      if (!this.expanded.has(parent)) this.toggle(parent);
    }
    this.active = path;
    this.#publish();
  }
  closeLinked() {
    if (!this.file?.linkedItem) return;
    this.#transfers.drop(this.file);
    this.#loading = undefined;
    this.file = undefined;
    this.#publish();
  }
  open(path: string, to?: SearchLine | number, linkedItem?: string) {
    if (linkedItem || this.file?.path !== path || this.file.linkedItem)
      this.#replace(new OpenFile(path, undefined, undefined, linkedItem));
    else if (to === undefined) return;
    if (to !== undefined) this.file!.navigate(to);
    this.#publish();
    this.more();
  }
  #replace(file: OpenFile) {
    this.#transfers.drop(this.file);
    this.#loading = undefined;
    this.file = file;
  }
  showRaw(raw: boolean) {
    if (!this.file) return;
    if (!raw) this.file.stop();
    this.file.raw = raw;
    this.#publish();
  }
  reload() {
    if (!this.file) return;
    const { path, raw, size, scroll } = this.file;
    this.file.release();
    const isInBeginning = scroll < this.file.lines * lineHeight;
    this.#replace(
      new OpenFile(
        path,
        undefined,
        isInBeginning ? Math.floor(scroll / lineHeight) + 1 : undefined,
        this.file.linkedItem,
      ),
    );
    Object.assign(this.file, { raw, size });
    this.#publish();
    this.more();
  }
  more() {
    const file = this.file;
    if (
      !this.#attached ||
      !file ||
      file.loading ||
      file.rest === "loading" ||
      file.changed ||
      file.failure ||
      file.next === null
    )
      return;
    void this.#read(file, false);
  }
  /** Reads a large file from where its text ends to its end, or to what the app can hold. */
  load() {
    const file = this.file;
    if (!this.#attached || !file?.canLoad) return;
    this.#transfers.hold(file);
    file.failure = undefined;
    file.rest = "loading";
    file.follows = true;
    const loading = {};
    this.#loading = loading;
    this.#publish();
    void this.#load(file, () => this.#loading === loading && file.rest === "loading");
  }
  /** Ends the loading of a large file. What is here stays. */
  stop() {
    this.#loading = undefined;
    this.file?.stop();
    this.#publish();
  }
  async #load(file: OpenFile, isLoading: () => boolean) {
    for (;;) {
      await this.#check;
      if (!isLoading()) break;
      if (file.next !== null) await this.#read(file, false);
      else
        await this.#transfers.reads.run(async () => {
          if (!isLoading()) return;
          const outcome = await this.#page(file, file.held);
          if (!isLoading()) return;
          if (outcome.ok) file.extend(outcome.value);
          else file.failure = outcome.failure;
        });
      if (!isLoading()) break;
      if (file.failure) file.rest = "failed";
      this.#publish();
    }
    this.#publish();
  }
  /** Shows the first line. */
  toStart() {
    this.file?.goTo(1);
    this.#publish();
  }
  /** Shows the last line, after reading what is missing of the beginning. Loads no rest. */
  toEnd() {
    const file = this.file;
    if (!file) return;
    const canRead = this.#attached && !file.failure && !file.changed && file.next !== null;
    if (canRead && file.rest === "untouched") {
      file.destination = Infinity;
      this.more();
    } else file.goTo(Infinity);
    this.#publish();
  }
  /** The whole text of the open file. Rejects when a part of it cannot be read any more. */
  async contents(): Promise<string> {
    const file = this.file;
    const epoch = this.#epoch;
    while (
      file &&
      file === this.file &&
      epoch === this.#epoch &&
      file.next !== null &&
      !file.failure &&
      !file.changed
    )
      await this.#read(file, false);
    if (!file || file !== this.file || file.next !== null || file.kind !== "text")
      throw new Error("The file is not here as a whole");
    return file.text.replace(/^\uFEFF/, "");
  }
  retry() {
    const file = this.file;
    if (!file || !this.#attached) return;
    if (file.rest === "failed") return this.load();
    file.failure = undefined;
    void this.#read(file, file.next === null || file.changed);
  }
  #page(file: OpenFile, offset: number, known?: string) {
    return file.linkedItem
      ? this.source.read(this.session, file.path, offset, known, file.linkedItem)
      : this.source.read(this.session, file.path, offset, known);
  }
  async #read(file: OpenFile, check: boolean) {
    const epoch = this.#epoch;
    const current = () => epoch === this.#epoch && this.file === file;
    file.pending++;
    this.#publish();
    await this.#transfers.reads.run(async () => {
      if (!current()) return;
      const known = check ? file.version : undefined;
      const offset = check ? 0 : file.next;
      if (offset !== null && (check || !file.changed)) {
        const outcome = await this.#page(file, offset, known);
        if (!current()) return;
        if (outcome.ok) file.append(outcome.value);
        else if (!check || file.rest !== "loading") file.failure = outcome.failure;
      }
    });
    if (!current()) return;
    file.pending--;
    this.#publish();
    if (file.destination !== undefined) this.more();
  }
  edit(query: string, options = this.options) {
    clearTimeout(this.#delay);
    this.#searchId++;
    this.query = query;
    this.options = options;
    this.results = undefined;
    this.#refreshPending = false;
    this.#findPending = validQuery(query) && validFindQuery(query) && "cached";
    if (!this.#findPending) this.found = undefined;
    this.#publish();
    this.#searchAt = Date.now() + 300;
    this.#scheduleSearch();
  }
  #scheduleSearch() {
    if (this.#attached && validQuery(this.query))
      this.#delay = setTimeout(this.#resumeSearch, Math.max(0, this.#searchAt - Date.now()));
  }
  search = () => {
    clearTimeout(this.#delay);
    if (!this.#attached || !validQuery(this.query)) return;
    this.results = undefined;
    this.#findPending = validFindQuery(this.query) && "cached";
    this.#publish();
    this.#resumeSearch();
  };
  get findingNames() {
    return this.#findPending !== false;
  }
  retryNames = () => {
    this.#findPending = "fresh";
    this.#publish();
    this.#resumeSearch();
  };
  #resumeSearch = () => {
    const id = ++this.#searchId;
    if (!this.results || this.#refreshPending)
      void this.source.search(this.session, this.query, this.options).then((result) => {
        if (this.#searchId !== id) return;
        this.#refreshPending = false;
        this.results = result;
        this.#publish();
      });
    if (this.#findPending)
      void this.source
        .find(this.session, this.query, this.#findPending === "fresh")
        .then((found) => {
          if (this.#searchId !== id) return;
          this.#findPending = false;
          this.found = found;
          this.#publish();
        });
  };
}
