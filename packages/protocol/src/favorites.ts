import { z } from "zod";
import { favoriteModelSchema } from "./directory.ts";

/**
 * A server answers these when it announces the `favorites` feature. Every client of the server
 * shares the one list, which the directory holds as its entity of the kind `favorites`.
 */
export const favoritesMethods = {
  /** Adds a model at the end. One that is already there keeps its place, name and provider. */
  "favorites.add": { params: favoriteModelSchema, result: z.object({}) },
  /** Removes a model. One that is not there is no failure. */
  "favorites.remove": {
    params: favoriteModelSchema.pick({ agent: true, model: true }),
    result: z.object({}),
  },
};
