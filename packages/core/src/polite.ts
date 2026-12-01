// A fetch for the public QoreChain endpoints that stays within their rate limits: requests from
// one process are spaced out, and a 429 or a 5xx is retried with exponential backoff (honouring
// Retry-After). Every REST read in Wicketgate goes through it.
const MIN_GAP_MS = Number(process.env.WICKETGATE_MIN_GAP_MS ?? 120); // about 8 requests a second per process
const MAX_TRIES = 6;
let next = 0;

async function slot() {
  const now = Date.now();
  const at = Math.max(now, next);
  next = at + MIN_GAP_MS;
  if (at > now) await new Promise((r) => setTimeout(r, at - now));
}

export async function politeFetch(url: string, init: Record<string, any> = {}): Promise<Response> {
  return fetchWithRetry(url, init, true);
}

/**
 * The same, but jumping the queue: for the few reads of a watcher's hot path (a batch was just
 * submitted and a fraud race is decided in seconds). Still retries 429s and 5xx with backoff.
 */
export async function politeFetchNow(url: string, init: Record<string, any> = {}): Promise<Response> {
  return fetchWithRetry(url, init, false);
}

async function fetchWithRetry(url: string, init: Record<string, any>, queued: boolean): Promise<Response> {
  const headers = { "User-Agent": "wicketgate/0.2", ...(init.headers ?? {}) };
  let wait = 1000;
  for (let attempt = 1; ; attempt++) {
    if (queued || attempt > 1) await slot();
    let res: Response | undefined;
    try {
      // a request that hangs must not stall a watcher: give each attempt 20 s
      res = await fetch(url, { signal: AbortSignal.timeout(20_000), ...init, headers });
    } catch (e) {
      if (attempt >= MAX_TRIES) throw e; // network error: retry a few times, then give up loudly
    }
    if (res && res.status !== 429 && res.status < 500) {
      // read the body here, so a connection the node cuts mid-download ("terminated") is retried
      // like any other network error instead of failing the caller (a cold watcher reads megabytes)
      try {
        const body = await res.arrayBuffer();
        return new Response(body, { status: res.status, statusText: res.statusText, headers: res.headers });
      } catch (e) {
        if (attempt >= MAX_TRIES) throw e;
        res = undefined;
      }
    }
    if (res && attempt >= MAX_TRIES) return res;
    const retryAfter = Number(res?.headers.get("retry-after"));
    // make rate limiting visible: a watcher that is being throttled must say so in its log
    console.log(`${new Date().toISOString()} [http] ${res ? `HTTP ${res.status}` : "network error"} from ${new URL(url).host}; retry ${attempt} in ${retryAfter > 0 ? retryAfter * 1000 : wait} ms${queued ? "" : " (hot path)"}`);
    await new Promise((r) => setTimeout(r, retryAfter > 0 ? retryAfter * 1000 : wait));
    wait = Math.min(wait * 2, 30_000);
  }
}
