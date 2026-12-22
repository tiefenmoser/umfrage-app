/**
 * Removes what Postgres refuses in `text` and `jsonb`: NUL characters and surrogates
 * without their other half, as text copied from a broken document may contain.
 */
export const storableText = (value: string): string => value.replace(/[\0\p{Surrogate}]/gu, "");
