import { randomUUID } from 'node:crypto';
import type { AuditLogEntry } from '@nebulaloom/protocol';
import { canonicalJson, sha256Hex } from './crypto.js';

export type AuditPersistFn = (entry: AuditLogEntry) => Promise<void> | void;

export interface AuditRecordInput {
  workspaceId: string;
  actorId: string;
  actorType: string;
  pluginId?: string;
  action: string;
  resource?: string;
  decision: 'allow' | 'deny' | 'pending_approval' | 'error';
  reason?: string;
  metadata?: Record<string, unknown>;
}

const GENESIS_HASH = '0'.repeat(64);

/**
 * Layer 7 Tamper-Evident Append-Only Audit Logger.
 * Each entry cryptographically chains to the previous entry's SHA-256 hash.
 */
export class AuditLogger {
  private readonly entries: AuditLogEntry[] = [];
  private lastHash: string = GENESIS_HASH;
  private persistFn?: AuditPersistFn;

  constructor(persistFn?: AuditPersistFn) {
    this.persistFn = persistFn;
  }

  setPersister(persistFn: AuditPersistFn): void {
    this.persistFn = persistFn;
  }

  hydrate(existingEntries: AuditLogEntry[]): void {
    this.entries.length = 0;
    this.entries.push(...existingEntries);
    const last = this.entries[this.entries.length - 1];
    this.lastHash = last ? last.hash : GENESIS_HASH;
  }

  async record(input: AuditRecordInput): Promise<AuditLogEntry> {
    const base = {
      id: `aud_${randomUUID()}`,
      timestamp: new Date().toISOString(),
      workspaceId: input.workspaceId,
      actorId: input.actorId,
      actorType: input.actorType,
      pluginId: input.pluginId,
      action: input.action,
      resource: input.resource,
      decision: input.decision,
      reason: input.reason,
      metadata: input.metadata,
      prevHash: this.lastHash,
    };

    const hash = sha256Hex(canonicalJson(base));
    const entry: AuditLogEntry = { ...base, hash };

    this.entries.push(entry);
    this.lastHash = hash;

    if (this.persistFn) {
      await this.persistFn(entry);
    }
    return entry;
  }

  list(limit = 100): AuditLogEntry[] {
    if (limit <= 0) return [];
    return this.entries.slice(-limit).reverse();
  }

  allChronological(): AuditLogEntry[] {
    return [...this.entries];
  }

  /** Verifies integrity of the entire audit hash chain */
  verifyChain(entriesToVerify?: AuditLogEntry[]): {
    valid: boolean;
    brokenAtIndex?: number;
    reason?: string;
  } {
    const list = entriesToVerify ?? this.entries;
    let expectedPrev = GENESIS_HASH;

    for (let i = 0; i < list.length; i++) {
      const entry = list[i]!;
      if (entry.prevHash !== expectedPrev) {
        return {
          valid: false,
          brokenAtIndex: i,
          reason: `Chain break at index ${i} (${entry.id}): prevHash mismatch`,
        };
      }
      const { hash, ...rest } = entry;
      const computed = sha256Hex(canonicalJson(rest));
      if (computed !== hash) {
        return {
          valid: false,
          brokenAtIndex: i,
          reason: `Tampered entry at index ${i} (${entry.id}): hash mismatch`,
        };
      }
      expectedPrev = hash;
    }
    return { valid: true };
  }
}
