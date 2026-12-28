const known = new Set<string>();

/**
 * Marks a request that may take longer than the 30 seconds Paseo waits, and that can be asked again: the PC goes on with it
 * meanwhile, and doing it twice changes nothing. kit/rpc-retry.ts asks these again instead of giving up.
 */
export function repeatable<Rpc extends { name: string }>(rpc: Rpc): Rpc {
  known.add(rpc.name);
  return rpc;
}
/** Paseo writes the plugin's name before the request's. */
export const isRepeatable = (operation: string) => known.has(operation.slice(operation.indexOf(".") + 1));
