import type { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import {
  errorCode,
  favoriteModelSchema,
  favoritesEntityId,
  followedLists,
  maxFavoriteModels,
  maxFavoritesBytes,
  type FavoriteModel,
  type ParsedParams,
} from "@whaleshark/protocol";
import type { Directory } from "./directory.ts";
import { MethodError } from "./method-error.ts";
import type { SavedSettings } from "./saved-settings/index.ts";
import { inTransaction } from "./session-store.ts";

interface FavoritesOptions {
  db: DatabaseSync;
  directory: Directory;
  saved: SavedSettings;
  now(): number;
  containsToken(text: string): boolean;
  log: (line: string) => void;
}

const partSchema = z.object({
  name: favoriteModelSchema.shape.name,
  provider: favoriteModelSchema.shape.provider.nullable(),
  /** Places the model in the list. */
  starred: z.number(),
});

const partOf = ({ agent, model }: Pick<FavoriteModel, "agent" | "model">) => `${agent}/${model}`;

/** The models a person starred on any of their computers, in the order they were starred in. */
export class Favorites {
  #options: FavoritesOptions;

  constructor(options: FavoritesOptions) {
    this.#options = options;
  }

  load(): void {
    this.#options.saved.onTaken(followedLists.favorites, () => this.#put());
    this.#put();
  }

  #put(): void {
    const { directory, log } = this.#options;
    let left = 0;
    const models: FavoriteModel[] = [];
    for (const model of this.#read(() => left++)) {
      const next = { models: [...models, model] };
      if (
        models.length < maxFavoriteModels &&
        !this.#options.containsToken(JSON.stringify(model)) &&
        Buffer.byteLength(JSON.stringify(next)) <= maxFavoritesBytes
      )
        models.push(model);
      else left++;
    }
    if (left) log(`${left} favorite models cannot be used here, so they are left out`);
    const before = directory.get("favorites", favoritesEntityId)?.data.models;
    if (!before || JSON.stringify(before) !== JSON.stringify(models))
      directory.put({ kind: "favorites", id: favoritesEntityId, data: { models } });
  }

  #read(unreadable: () => void): FavoriteModel[] {
    return [...this.#options.saved.parts(followedLists.favorites)]
      .flatMap(([part, value]) => {
        if (value === null) return [];
        const slash = part.indexOf("/");
        const stored = partSchema.safeParse(value);
        const model = favoriteModelSchema.safeParse({
          agent: part.slice(0, slash),
          model: part.slice(slash + 1),
          name: stored.data?.name,
          ...(stored.data?.provider && { provider: stored.data.provider }),
        });
        if (stored.success && model.success)
          return [{ part, starred: stored.data.starred, model: model.data }];
        unreadable();
        return [];
      })
      .sort((a, b) => a.starred - b.starred || (a.part < b.part ? -1 : 1))
      .map(({ model }) => model);
  }

  add({ agent, model, name, provider }: FavoriteModel): void {
    if (this.#options.containsToken(JSON.stringify([agent, model, name, provider])))
      throw new MethodError(errorCode.notAllowed, "A favorite model contains private text");
    const models = this.#models();
    if (models.some((row) => row.agent === agent && row.model === model)) return;
    const data = { models: [...models, { agent, model, name, provider }] };
    if (
      data.models.length > maxFavoriteModels ||
      Buffer.byteLength(JSON.stringify(data)) > maxFavoritesBytes
    )
      throw new MethodError(errorCode.limitReached, "There is no room for another favorite model.");
    this.#change(partOf({ agent, model }), {
      name,
      provider: provider ?? null,
      starred: this.#nextPlace(),
    });
  }

  remove(model: ParsedParams<"favorites.remove">): void {
    const part = partOf(model);
    if ((this.#options.saved.parts(followedLists.favorites).get(part) ?? null) !== null)
      this.#change(part, null);
  }

  #models() {
    return this.#options.directory.get("favorites", favoritesEntityId)?.data.models ?? [];
  }

  /** After every model there is, also when they were starred within one millisecond. */
  #nextPlace() {
    const places = [...this.#options.saved.parts(followedLists.favorites).values()].map(
      (value) => partSchema.safeParse(value).data?.starred ?? 0,
    );
    return Math.max(this.#options.now(), ...places.map((place) => place + 1));
  }

  #change(part: string, value: z.input<typeof partSchema> | null) {
    const { db, saved } = this.#options;
    const changed = inTransaction(db, () =>
      saved.change(followedLists.favorites, new Map([[part, value]])),
    );
    saved.tell(changed);
    this.#put();
  }
}
