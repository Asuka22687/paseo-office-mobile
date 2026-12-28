import type { RpcInput, RpcOutput } from "../../host/contract";
import type { viewerChunkRpc } from "../../core/shared/viewers";
import { withRetry } from "../rpc-retry";
import { t } from "../../core/shared/words";

/** How many chunks are on their way at once. */
const PARALLEL_CHUNKS = 3;
/** One that comes this soon leaves room for others beside it. */
const QUICK_MS = 5_000;
/** Waits about half a minute for a lost connection, as between Wi-Fi and LTE or in an elevator. */
export const PATIENT = { attempts: 10 };

// Coming back to a drawing soon should not download it again, as from the item's details or from another page.
// Hold only one bounded, compressed file and release it even if the app stays open.
let recent: { key: string; chunks: string[] } | undefined;
let expire: ReturnType<typeof setTimeout> | undefined;
function remember(key: string, chunks: string[]) {
  clearTimeout(expire);
  recent = { key, chunks };
  expire = setTimeout(() => { recent = undefined; }, 10 * 60_000);
}

type ChunkInput = RpcInput<typeof viewerChunkRpc>;

interface TransferOptions {
  hostId: string;
  source: Omit<ChunkInput, "index">;
  transfer: { bytes: number; chunks: number };
  refresh: boolean;
  active(): boolean;
  fetchChunk(input: ChunkInput): Promise<RpcOutput<typeof viewerChunkRpc>>;
  onChunk(index: number, data: string): void;
}

/** Fetch in parallel, deliver in order, and cache only a fully delivered model. */
export async function transferChunks({ hostId, source, transfer, refresh, active, fetchChunk, onChunk }: TransferOptions) {
  const { kind, path, mtime, revision, gzip } = source;
  const key = gzip && revision && transfer.bytes <= 8 * 1024 * 1024
    ? JSON.stringify([hostId, kind, path, mtime, revision, transfer.bytes, transfer.chunks])
    : null;
  if (key && recent?.key === key) {
    if (!refresh) {
      const { chunks } = recent;
      for (let i = 0; i < chunks.length && active(); i++) onChunk(i, chunks[i]);
      return;
    }
    // A failed retry must not resurrect the transfer the user just discarded.
    clearTimeout(expire);
    recent = undefined;
  }
  const collected: string[] | null = key ? [] : null;
  const ask = (index: number) => {
    const chunk = fetchChunk({ ...source, index }).then(({ data }) => { asked.here = true; return data; }), asked = { chunk, here: false };
    // A later chunk may fail before its turn. Then it is asked for again.
    chunk.catch(() => undefined);
    return asked;
  };
  const pending: ReturnType<typeof ask>[] = [];
  let next = 0, most = PARALLEL_CHUNKS;
  const fill = () => { while (pending.length < most && next < transfer.chunks) pending.push(ask(next++)); };

  fill();
  for (let index = 0; index < transfer.chunks; index++) {
    let first = pending.shift(), late = false;
    const since = Date.now();
    const chunk = await withRetry(() => {
      late = !first;
      const asked = first ?? ask(index);
      first = undefined;
      return asked.chunk;
    }, { ...PATIENT, timeoutMs: 20_000, shouldContinue: active });
    if (!active()) return;
    if (!chunk) throw new Error(t("Part of the model data is missing. Try again."));
    if (late) {
      // An answer got lost, or the connection is so slow that several at once only make each other late.
      most = 1;
      // Answers come in turn. What was asked before this one and is not here got lost with it.
      const lost = pending.findIndex(({ here }) => !here);
      if (lost >= 0) next -= pending.splice(lost).length;
    } else if (Date.now() - since < QUICK_MS) most = Math.min(PARALLEL_CHUNKS, most + 1);
    fill();
    collected?.push(chunk);
    onChunk(index, chunk);
  }
  if (key && collected && active()) remember(key, collected);
}
