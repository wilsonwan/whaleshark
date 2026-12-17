/**
  Runs tasks with at most `size` of them at once, in the order they were added. A task whose
  `signal` aborts before it starts never runs, and its promise never settles.
*/
export function createQueue(size: number) {
  let running = 0;
  const waiting: { start: () => void; signal: AbortSignal }[] = [];
  const next = () => {
    while (running < size && waiting.length > 0) {
      const entry = waiting.shift()!;
      if (!entry.signal.aborted) entry.start();
    }
  };
  return {
    run<T>(task: () => Promise<T>, signal: AbortSignal): Promise<T> {
      return new Promise<T>((resolve, reject) => {
        waiting.push({
          signal,
          start: () => {
            running++;
            task()
              .then(resolve, reject)
              .finally(() => {
                running--;
                next();
              });
          },
        });
        next();
      });
    },
  };
}

export type Queue = ReturnType<typeof createQueue>;
