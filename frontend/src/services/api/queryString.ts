export type QueryParamValue = string | number | boolean | null | undefined;

/** Serializes defined query parameters into `?k=v&...`, omitting nullish/empty values. */
export function toQueryString(params: Readonly<Record<string, QueryParamValue>> = {}): string {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null || value === '') {
      continue;
    }
    searchParams.set(key, String(value));
  }
  const encoded = searchParams.toString();
  return encoded ? `?${encoded}` : '';
}
