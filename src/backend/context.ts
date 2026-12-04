import { FetchCreateContextFnOptions } from "@trpc/server/adapters/fetch";

export type WorkerContext = {
  waitUntil: (promise: Promise<unknown>) => void;
};

export const createContext = async (
  { req, resHeaders }: FetchCreateContextFnOptions,
  ctx: WorkerContext
) => {
  return {
    req,
    resHeaders,
    waitUntil: ctx.waitUntil.bind(ctx),
  } as const;
};

export type Context = {
  req: Request;
  resHeaders: Headers;
  waitUntil: (promise: Promise<unknown>) => void;
};
