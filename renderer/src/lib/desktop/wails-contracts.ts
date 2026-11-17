/** A successful bridge operation that requires a DTO must not return null. */
export function requireWailsResult<T>(value: T | null | undefined, operation: string): T {
  if (value == null) throw new Error(`${operation}: 后端未返回结果`)
  return value
}

/** Go maps are generated with optional values; omit absent entries at the boundary. */
export function definedRecord<T>(source: Record<string, T | null | undefined> | null | undefined): Record<string, T> {
  const entries = Object.entries(source ?? {}).filter((entry): entry is [string, T] => entry[1] != null)
  return Object.fromEntries(entries)
}
