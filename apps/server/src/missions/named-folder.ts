import { errorCode } from "@whaleshark/protocol";
import { cutString } from "../item-size.ts";
import { ListingError } from "../sessions.ts";

interface Folder {
  id: string;
  name: string;
  path: string;
}

const plain = (name: string) => name.trim().toLowerCase();

/** Room for the folders in a refusal, which an agent reads up to 2,600 characters of. */
const listingRoom = 2400;
const maxName = 40;

function listed(folders: readonly Folder[]): string {
  const room = Math.max(24, Math.floor(listingRoom / folders.length) - maxName - 50);
  return folders
    .map(
      ({ id, name, path }) => `“${cutString(name, maxName)}”, ${cutString(path, room)}, id ${id}`,
    )
    .join("; ");
}

/** The id of the folder of a project that an agent names by its id, its path or its name. */
export function folderNamed(folders: readonly Folder[], given: string): string {
  const ways: ((folder: Folder) => boolean)[] = [
    ({ id }) => id === given,
    ({ path }) => path === given,
    ({ name }) => name === given,
    ({ name }) => plain(name) === plain(given),
  ];
  const found = ways.map((way) => folders.filter(way)).find(({ length }) => length > 0) ?? [];
  if (found.length === 1) return found[0]!.id;
  const why = found.length
    ? "Several folders of the project have that name, so give the id"
    : "The project has no folder with that name, path or id";
  throw new ListingError(errorCode.notFound, `${why}. Its folders: ${listed(folders)}`);
}
