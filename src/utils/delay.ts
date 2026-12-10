/** Resolves after `ms` milliseconds. A module of its own so tests can latch it. */
export const delay = (ms: number) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));
