import { expect, test, vi } from "vite-plus/test";
import { Film, sentenceAt } from "./film";

const sentences = [
  { at: 0, text: "First." },
  { at: 1000, text: "Second." },
];

function start(duration = 2000) {
  const film = new Film(duration, sentences);
  const said: number[] = [];
  let begin = () => {};
  let end = () => {};
  const narrator = {
    say: vi.fn((index: number, onStart: () => void) => {
      said.push(index);
      begin = onStart;
      return new Promise<void>((resolve) => {
        end = resolve;
      });
    }),
    pause: vi.fn(),
    resume: vi.fn(),
    hush: vi.fn(),
  };
  let now = 0;
  film.tick(now);
  return {
    film,
    said,
    narrator,
    begin: () => begin(),
    end: async () => {
      end();
      await Promise.resolve();
      await Promise.resolve();
    },
    run: (ms: number) => {
      for (let step = 0; step < ms; step += 100) film.tick((now += 100));
      return film.state().time;
    },
  };
}

test("a film without a voice runs in its own time, stops at its end and begins again", () => {
  const { film, run } = start();
  film.play();
  run(100);
  const from = film.state().time;
  expect(run(500)).toBe(from + 500);
  expect(run(3000)).toBe(2000);
  expect(film.state().isPlaying).toBe(false);
  film.play();
  expect(film.state()).toMatchObject({ time: 0, isPlaying: true });
});

test("the picture waits until a sentence begins, and for one that takes longer than its time", async () => {
  const { film, narrator, said, begin, end, run } = start();
  film.narrate(narrator);
  film.play();
  expect(run(500)).toBe(0);
  expect(film.state().isWaiting).toBe(true);
  begin();
  expect(run(3000)).toBe(1000);
  expect(said).toEqual([0]);
  expect(film.state()).toMatchObject({ isPlaying: true, isWaiting: true });
  await end();
  run(100);
  expect(said).toEqual([0, 1]);
  begin();
  expect(run(5000)).toBe(2000);
  expect(film.state()).toMatchObject({ isPlaying: true, isWaiting: true });
  await end();
  run(100);
  expect(film.state()).toMatchObject({ time: 2000, isPlaying: false, isWaiting: false });
});

test("a pause holds the voice, and another place leaves it off", () => {
  const { film, narrator, said, begin, run } = start();
  film.narrate(narrator);
  film.play();
  run(100);
  begin();
  film.pause();
  expect(narrator.pause).toHaveBeenCalledOnce();
  film.play();
  expect(narrator.resume).toHaveBeenCalledOnce();
  film.seek(1200);
  expect(narrator.hush).toHaveBeenCalledOnce();
  run(100);
  expect(said).toEqual([0, 1]);
  film.seek(1600);
  begin();
  run(300);
  expect(said).toEqual([0, 1]);
  expect(film.state().time).toBeGreaterThan(1600);
});

test("the time of the picture leads where there is one", () => {
  const { film } = start();
  film.play();
  film.tick(10, 640);
  expect(film.state().time).toBe(640);
  film.tick(20, 600);
  expect(film.state().time).toBe(640);
});

test("a caption stands until the next one", () => {
  const later = [{ at: 500, text: "First." }, sentences[1]!];
  expect(sentenceAt(later, 499)).toBeUndefined();
  expect(sentenceAt(later, 999)?.text).toBe("First.");
  expect(sentenceAt(later, 1000)?.text).toBe("Second.");
});
