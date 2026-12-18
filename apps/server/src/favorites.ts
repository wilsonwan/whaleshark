import type { DatabaseSync } from "node:sqlite";
import {
  errorCode,
  favoriteModelSchema,
  favoritesEntityId,
  maxFavoriteModels,
  maxFavoritesBytes,
  type FavoriteModel,
  type ParsedParams,
} from "@whaleshark/protocol";
import type { Directory } from "./directory.ts";
import { MethodError } from "./method-error.ts";

interface FavoritesOptions {
  db: DatabaseSync;
  directory: Directory;
  containsToken(text: string): boolean;
  log: (line: string) => void;
}

export class Favorites {
  #options: FavoritesOptions;

  constructor(options: FavoritesOptions) {
    this.#options = options;
  }

  load(): void {
    const rows = this.#options.db
      .prepare("SELECT agent, model, name, provider FROM favorite_models ORDER BY position")
      .all();
    const models = rows.flatMap(({ provider, ...row }) => {
      const parsed = favoriteModelSchema.safeParse({ ...row, ...(provider && { provider }) });
      return parsed.success ? [parsed.data] : [];
    });
    if (models.length < rows.length)
      this.#options.log("Some stored favorite models cannot be read, so they are left out");
    this.#options.directory.put({ kind: "favorites", id: favoritesEntityId, data: { models } });
  }

  add({ agent, model, name, provider }: FavoriteModel): void {
    const { db } = this.#options;
    if (this.#options.containsToken(JSON.stringify([agent, model, name, provider])))
      throw new MethodError(errorCode.notAllowed, "A favorite model contains private text");
    const models = this.#options.directory.get("favorites", favoritesEntityId)?.data.models ?? [];
    if (models.some((row) => row.agent === agent && row.model === model)) return;
    const data = { models: [...models, { agent, model, name, provider }] };
    if (
      data.models.length > maxFavoriteModels ||
      Buffer.byteLength(JSON.stringify(data)) > maxFavoritesBytes
    )
      throw new MethodError(errorCode.limitReached, "There is no room for another favorite model.");
    db.prepare(
      "INSERT OR REPLACE INTO favorite_models (agent, model, name, provider) VALUES (?, ?, ?, ?)",
    ).run(agent, model, name, provider ?? null);
    this.load();
  }

  remove({ agent, model }: ParsedParams<"favorites.remove">): void {
    const { changes } = this.#options.db
      .prepare("DELETE FROM favorite_models WHERE agent = ? AND model = ?")
      .run(agent, model);
    if (changes) this.load();
  }
}
