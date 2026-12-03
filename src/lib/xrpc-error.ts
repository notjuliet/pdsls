/** A failed XRPC response, as @atcute/client returns it rather than throwing. */
interface FailedResponse {
  status: number;
  headers: Headers;
  data: { error: string; message?: string };
}

/** How long until a rate limit lifts, from its `ratelimit-reset` header (Unix seconds). */
const describeWait = (headers: Headers) => {
  const reset = Number(headers.get("ratelimit-reset"));
  if (!Number.isFinite(reset) || reset <= 0) return "a little while";
  const minutes = Math.ceil((reset * 1000 - Date.now()) / 60_000);
  if (minutes <= 1) return "a minute";
  if (minutes < 60) return `${minutes} minutes`;
  const hours = Math.ceil(minutes / 60);
  return hours === 1 ? "an hour" : `${hours} hours`;
};

/** What went wrong with a request, in words to show the user. */
export const xrpcErrorMessage = (res: FailedResponse) => {
  if (res.status === 429 || res.data.error === "RateLimitExceeded") {
    return `Too many requests: your PDS is rate limiting you. Try again in ${describeWait(res.headers)}.`;
  }
  return res.data.message ? `${res.data.error}: ${res.data.message}` : res.data.error;
};
