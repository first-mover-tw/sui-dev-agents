import type { SuiNetwork } from "./client.js";

/** A simulated transaction waiting to be sent. */
export interface PendingTx {
  id: string;
  kind: "transfer" | "call" | "publish";
  network: SuiNetwork;
  signer: string;
  txBytes: Uint8Array;
  createdAt: number;
}

/** Transactions waiting for sui_wallet_execute, in memory only. Each can be taken once. */
export class PendingStore {
  private readonly entries = new Map<string, PendingTx>();
  private readonly ttlMs: number;
  private readonly max: number;

  constructor(opts: { ttlMs?: number; max?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? 600_000;
    this.max = opts.max ?? 20;
  }

  add(entry: Omit<PendingTx, "id">, randomHex: string): PendingTx {
    const id = `${entry.kind}-${entry.network}-${randomHex}`;
    // Replacing an entry would make an id the user has already seen stand for another transaction.
    if (this.entries.has(id)) throw new Error(`pending_id ${id} is already in use; run the dry run again`);
    const pending = { ...entry, id };
    this.entries.set(id, pending);
    // A Map iterates in insertion order: the first key is the oldest entry.
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
    return pending;
  }

  /** Removes the entry whether or not it has expired. */
  take(id: string, now: number): PendingTx | { error: string } {
    const pending = this.entries.get(id);
    this.entries.delete(id);
    if (!pending || now - pending.createdAt >= this.ttlMs) {
      return { error: "Unknown, used or expired pending_id. Run the dry run again to get a new one." };
    }
    return pending;
  }
}
