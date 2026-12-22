import { expect } from "vitest";

const LIMIT_MS = 2000;

/**
 * Fails when something takes many times longer than it should. Reading a long message takes about 50 ms, and a slow
 * way to read it takes many seconds; the limit between them leaves room for the pipeline, which is several times
 * slower and busy with other tests. A single slow run says nothing, so it gets a few more.
 */
export function expectQuick(run: () => void, what?: string): void {
  let best = Number.POSITIVE_INFINITY;
  for (let attempt = 0; attempt < 5 && best >= LIMIT_MS; attempt += 1) {
    const start = performance.now();
    run();
    best = Math.min(best, performance.now() - start);
  }
  expect(best, what).toBeLessThan(LIMIT_MS);
}

/** Four thousand characters of the same words, about as long as a message can be. */
export const filled = (piece: string) => piece.repeat(Math.ceil(4000 / piece.length)).slice(0, 4000);
