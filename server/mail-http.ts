import { proxyHttpDispatcher } from "./http-proxy.ts";

type Request = { background: boolean; start(): void };
const waiting: Request[] = [];
let active = 0;
let background = 0;
let foregroundStreak = 0;
function pump() {
  while (active < 4) {
    const eligible = (request: Request) => !request.background || background < 3;
    const preferred = waiting.findIndex((request) => eligible(request) && request.background === (foregroundStreak >= 4));
    const index = preferred < 0 ? waiting.findIndex(eligible) : preferred;
    if (index < 0) return;
    waiting.splice(index, 1)[0].start();
  }
}

export function mailFetch(url: string | URL, init: RequestInit, lowPriority = false) {
  return new Promise<Response>((resolve, reject) => {
    const request: Request = { background: lowPriority, start: () => {
      init.signal?.removeEventListener("abort", abort);
      active++;
      if (lowPriority) { background++; foregroundStreak = 0; }
      else foregroundStreak++;
      void (async () => fetch(url, { ...init, dispatcher: proxyHttpDispatcher(url) } as RequestInit))()
        .then(resolve, reject).finally(() => {
          active--;
          if (lowPriority) background--;
          pump();
        });
    } };
    const abort = () => {
      const index = waiting.indexOf(request);
      if (index >= 0) waiting.splice(index, 1);
      reject(init.signal?.reason);
      pump();
    };
    if (init.signal?.aborted) { abort(); return; }
    init.signal?.addEventListener("abort", abort, { once: true });
    waiting.push(request);
    pump();
  });
}
