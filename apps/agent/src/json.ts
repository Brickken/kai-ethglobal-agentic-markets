/** JSON.stringify that writes bigints as decimal strings (viem returns uint256 values as bigint). */
export function toJson(value: unknown, space?: number): string {
  return JSON.stringify(value, (_key, item: unknown) => (typeof item === 'bigint' ? item.toString() : item), space);
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
