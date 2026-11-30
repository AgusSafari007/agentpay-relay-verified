// Hash-chained audit log (JSONL) — the accountability layer of the demo.
//
// Every event (badge check, payment, delivery, rejection, registration)
// is appended as one JSON line carrying the SHA-256 of the previous line,
// forming a tamper-evident chain. The chain head is periodically anchored
// on Concordium testnet as a RegisterData transaction (see
// concordiumClient.anchorData), so the whole history can be proven from
// a CCDScan link. Pattern adapted from the Horizon Agent `trades.jsonl`
// discipline in the HSK hackathon project.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export const GENESIS_HASH = "0".repeat(64);

export interface AuditEvent {
  seq: number;
  ts: string;
  type: string;
  data: Record<string, unknown>;
  prevHash: string;
  hash: string;
}

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

// Deterministic JSON: object keys sorted recursively, so the hash does
// not depend on insertion order.
export function stableStringify(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`).join(",")}}`;
}

export function computeEventHash(e: Omit<AuditEvent, "hash">): string {
  return sha256Hex(
    [e.prevHash, String(e.seq), e.ts, e.type, stableStringify(e.data)].join("\n"),
  );
}

export class AuditLog {
  filePath: string;
  #events: AuditEvent[] = [];

  constructor(filePath: string) {
    this.filePath = filePath;
    if (fs.existsSync(filePath)) {
      const lines = fs.readFileSync(filePath, "utf8").split("\n").filter(Boolean);
      this.#events = lines.map((l) => JSON.parse(l) as AuditEvent);
    }
  }

  get length(): number {
    return this.#events.length;
  }

  events(): AuditEvent[] {
    return [...this.#events];
  }

  headHash(): string {
    return this.#events.length ? this.#events[this.#events.length - 1].hash : GENESIS_HASH;
  }

  append(type: string, data: Record<string, unknown>): AuditEvent {
    const prevHash = this.headHash();
    const base: Omit<AuditEvent, "hash"> = {
      seq: this.#events.length,
      ts: new Date().toISOString(),
      type,
      data,
      prevHash,
    };
    const event: AuditEvent = { ...base, hash: computeEventHash(base) };
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.appendFileSync(this.filePath, JSON.stringify(event) + "\n", "utf8");
    this.#events.push(event);
    return event;
  }

  verify(): { ok: boolean; checked: number; firstBadSeq: number | null } {
    let prevHash = GENESIS_HASH;
    for (const e of this.#events) {
      if (e.prevHash !== prevHash || e.hash !== computeEventHash(e)) {
        return { ok: false, checked: e.seq, firstBadSeq: e.seq };
      }
      prevHash = e.hash;
    }
    return { ok: true, checked: this.#events.length, firstBadSeq: null };
  }

  // Bytes anchored on-chain: a compact commitment to (head, length).
  anchorPayload(): Uint8Array {
    return new TextEncoder().encode(
      JSON.stringify({ head: this.headHash(), events: this.#events.length }),
    );
  }
}
