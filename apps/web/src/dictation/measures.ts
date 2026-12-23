import type { DictationModel, ModelMeasures } from "@whaleshark/protocol";
import type { MachineDictation } from "./source";

export const steps = 5;
/** How much speech the speed shown is for, in seconds. */
const spokenSeconds = 30;

export type SpeedOn = "gpu" | "cpu";
export type ModelOrder = "suggested" | "accuracy" | "speed";
type Measured = DictationModel & { measured: ModelMeasures };

/** What the models of a computer run on, which decides which speed counts. */
export const speedOn = ({ device, gpu }: Pick<MachineDictation, "device" | "gpu">): SpeedOn =>
  device === "cpu" || gpu.state !== "available" ? "cpu" : "gpu";

const wordsRight = ({ wordErrors }: ModelMeasures) => 100 - wordErrors;
const speed = ({ cpuSpeed, gpuSpeed }: ModelMeasures, on: SpeedOn) =>
  on === "gpu" ? gpuSpeed : cpuSpeed;
const within = (value: number) => Math.min(steps, Math.max(1, value));

/** From 94% of words, one step, to 97%, five. */
const accuracyLevel = (measures: ModelMeasures) =>
  within(1 + ((wordsRight(measures) - 94) / 3) * (steps - 1));

/** One step at twice the speed of speech, and one more each time that doubles. */
const speedLevel = (measures: ModelMeasures, on: SpeedOn) => within(Math.log2(speed(measures, on)));

export const accuracy = (measures: ModelMeasures) => ({
  steps: Math.round(accuracyLevel(measures)),
  text: `${wordsRight(measures).toFixed(1)}% of words`,
});

export function speedShown(measures: ModelMeasures, on: SpeedOn) {
  const seconds = spokenSeconds / speed(measures, on);
  return {
    steps: Math.round(speedLevel(measures, on)),
    text: `${spokenSeconds} s in ${seconds.toFixed(1)} s`,
  };
}

const isMeasured = (model: DictationModel): model is Measured => !!model.measured;

const both = ({ measured }: Measured, on: SpeedOn) =>
  accuracyLevel(measured) + speedLevel(measured, on);

const highest = (models: readonly Measured[], of: (model: Measured) => number) =>
  models.toSorted((a, b) => of(b) - of(a))[0]?.id;

/** The word for up to three models, by their id. A model gets one at most. */
export function modelWords(models: readonly DictationModel[], on: SpeedOn): Map<string, string> {
  const measured = models.filter(isMeasured);
  const english = measured.filter(({ languages }) => languages === "English");
  const words = new Map<string, string>();
  for (const [word, id] of [
    ["Best for English", highest(english, (model) => both(model, on))],
    ["Most accurate", highest(measured, (model) => wordsRight(model.measured))],
    ["Fastest", highest(measured, (model) => speed(model.measured, on))],
  ] as const)
    if (id !== undefined && !words.has(id)) words.set(id, word);
  return words;
}

/** The models in the order asked for. Those without measures keep their order, at the end. */
export function orderModels(
  models: readonly DictationModel[],
  order: ModelOrder,
  on: SpeedOn,
): DictationModel[] {
  const value = (model: Measured) => {
    switch (order) {
      case "suggested":
        return both(model, on);
      case "accuracy":
        return wordsRight(model.measured);
      case "speed":
        return speed(model.measured, on);
    }
  };
  return [
    ...models.filter(isMeasured).toSorted((a, b) => value(b) - value(a)),
    ...models.filter((model) => !isMeasured(model)),
  ];
}
