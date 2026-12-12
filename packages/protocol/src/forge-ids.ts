import { boundedText } from "./messages.ts";

export const forgeRunIdSchema = boundedText(40).refine((id) => !/\p{Cc}/u.test(id));
export const forgeJobIdSchema = forgeRunIdSchema;
