import { expect } from "vitest";

/**
 * Fails when something takes many times longer than it should. Reading a long message takes about 50 ms, and a slow
 * way to read it takes many seconds; the limit between them leaves room for a busy machine.
 */
export function expectQuick(run: () => void, what?: string): void {
  const took = Array.from({ length: 5 }, () => {
    const start = performance.now();
    run();
    return performance.now() - start;
  });
  expect(Math.min(...took), what).toBeLessThan(1000);
}

/** Four thousand characters of the same words, about as long as a message can be. */
export const filled = (piece: string) => piece.repeat(Math.ceil(4000 / piece.length)).slice(0, 4000);
