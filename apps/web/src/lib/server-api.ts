const apiOrigin = process.env.INTERNAL_API_ORIGIN ?? "http://127.0.0.1:4000";

/**
 * Reads a public, unauthenticated API endpoint while rendering on the server, so pages can
 * paint with the answer instead of shifting once the browser fetches it. Returns `undefined`
 * when the API is slow or unreachable; callers fall back to fetching in the browser.
 */
export async function fetchPublicApi<T>(path: string, timeoutMs = 1500): Promise<T | undefined> {
  try {
    const response = await fetch(`${apiOrigin}${path}`, {
      cache: "no-store",
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!response.ok) return undefined;
    return (await response.json()) as T;
  } catch {
    return undefined;
  }
}
