// The Pages build replaces this endpoint with null. Private reference records
// are available only on a server deployment with verified owner authentication.
export const REFERENCE_ENDPOINT = /* NEXTSTEP_REFERENCE_ENDPOINT */ '/api/reference-workspace';

// The public Pages edition can open the approved semester example. This is
// separate from the authenticated owner reference and contains no credentials.
export const PROJECT_CALENDAR_ENABLED = /* NEXTSTEP_PROJECT_CALENDAR */ false;

/** Return null on static hosting without making a network request. */
export async function requestReferenceWorkspace({ fetchImpl = globalThis.fetch, signal } = {}) {
  if (REFERENCE_ENDPOINT === null) return null;
  return fetchImpl(REFERENCE_ENDPOINT, {
    credentials: 'same-origin',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
    signal: signal ?? AbortSignal.timeout(15000),
  });
}
