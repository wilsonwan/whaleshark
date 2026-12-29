import {
  firstCommitFeature,
  gitFoldersFeature,
  gitHubRepositoriesFeature,
  newFolderFeature,
  projectPlacesFeature,
} from "@whaleshark/protocol";
import { useEffect, useState } from "react";
import { useConnection, useSource, type ConnectionStatus, type FolderListing } from "../sessions";

/** Null while the connection cannot tell. */
export function offers(connection: ConnectionStatus, feature: string): boolean | null {
  if (connection.source === "sample") return true;
  const { state } = connection;
  return state.state === "connected" ? state.features.includes(feature) : null;
}

/** Whether the server can make a folder. A lost connection keeps the last answer. */
export const useOffersNewFolder = () => useOffers(newFolderFeature);

/** Whether a new folder starts with a commit, and the server tells which names are free. */
export const useOffersFirstCommit = () => useOffers(firstCommitFeature);

/** Whether the server can look for Git folders. A lost connection keeps the last answer. */
export const useOffersGitFolders = () => useOffers(gitFoldersFeature);

/** Whether the server can list repositories, and choose where a clone goes. */
export const useOffersRepositories = () => useOffers(gitHubRepositoriesFeature);

/** Whether the server says where projects may come from, and what of them asks for trust. */
export const useOffersProjectPlaces = () => useOffers(projectPlacesFeature);

function useOffers(feature: string): boolean {
  const now = offers(useConnection(), feature);
  const [known, setKnown] = useState(now ?? false);
  if (now !== null && now !== known) setKnown(now);
  return now ?? known;
}

export function holdsProjects(home: FolderListing): boolean {
  return home.entries.some((entry) => entry.git || entry.project !== undefined);
}

/**
  Whether a new folder is the main way to a first project: there is no project yet, and none of
  the folders in the home folder is a Git repository.
*/
export function useStartsWithNewFolder(hasProjects: boolean): boolean {
  const source = useSource();
  const asks = useOffersNewFolder() && !hasProjects;
  const [found, setFound] = useState(false);
  useEffect(() => {
    if (!asks) return;
    let current = true;
    void source.listFolder({ hidden: false }).then((home) => {
      if (current) setFound(home.ok && holdsProjects(home.value));
    });
    return () => {
      current = false;
    };
  }, [source, asks]);
  return asks && !found;
}
