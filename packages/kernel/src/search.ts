import type { Principal, SearchResultItem } from '@nebulaloom/protocol';
import type { PolicyEngine } from '@nebulaloom/security';

export type { SearchResultItem };

export type LiveSearchProvider = (
  query: string,
  principal: Principal
) => Promise<SearchResultItem[]> | SearchResultItem[];

/**
 * RFC-001 Cross-Plugin Global Search SPI (Cmd+K).
 * Aggregates documents & live search providers across ALL enabled plugins while
 * strictly enforcing User Permission + per-document ACL filtering so unprivileged
 * users never see restricted records in global search.
 */
export class GlobalSearchService {
  private readonly documents = new Map<string, SearchResultItem>();
  private readonly providers = new Map<string, LiveSearchProvider>();

  constructor(private readonly policy: PolicyEngine) {}

  indexDocument(doc: SearchResultItem): void {
    this.documents.set(`${doc.pluginId}:${doc.id}`, doc);
  }

  removeDocument(pluginId: string, id: string): void {
    this.documents.delete(`${pluginId}:${id}`);
  }

  removePluginDocuments(pluginId: string): void {
    for (const key of this.documents.keys()) {
      if (key.startsWith(`${pluginId}:`)) {
        this.documents.delete(key);
      }
    }
    this.providers.delete(pluginId);
  }

  registerProvider(pluginId: string, provider: LiveSearchProvider): () => void {
    this.providers.set(pluginId, provider);
    return () => {
      if (this.providers.get(pluginId) === provider) {
        this.providers.delete(pluginId);
      }
    };
  }

  private isAllowed(item: SearchResultItem, principal: Principal): boolean {
    try {
      if (item.workspaceId && item.workspaceId !== principal.workspaceId) {
        return false;
      }
      if (item.requiredPermission) {
        const evalRes = this.policy.evaluate({
          principal,
          requiredPermission: item.requiredPermission,
        });
        if (!evalRes.allowed) return false;
      }
      if (item.allowedUserIds && item.allowedUserIds.length > 0) {
        if (!item.allowedUserIds.includes('*') && !item.allowedUserIds.includes(principal.id)) {
          return false;
        }
      }
      return true;
    } catch {
      // Fail-closed: never expose search items if policy evaluation fails
      return false;
    }
  }

  async search(queryRaw: string, principal: Principal, limit = 20): Promise<SearchResultItem[]> {
    const q = queryRaw.trim().toLowerCase();
    const candidates: SearchResultItem[] = [];

    // 1. Push-indexed documents
    for (const doc of this.documents.values()) {
      if (!this.isAllowed(doc, principal)) continue;
      if (
        !q ||
        doc.title.toLowerCase().includes(q) ||
        doc.snippet.toLowerCase().includes(q) ||
        doc.entityType.toLowerCase().includes(q)
      ) {
        candidates.push(doc);
      }
    }

    // 2. Live search providers registered by plugins/kernel
    for (const provider of this.providers.values()) {
      try {
        const items = await provider(q, principal);
        for (const item of items) {
          if (!this.isAllowed(item, principal)) continue;
          if (
            !q ||
            item.title.toLowerCase().includes(q) ||
            item.snippet.toLowerCase().includes(q) ||
            item.entityType.toLowerCase().includes(q)
          ) {
            candidates.push(item);
          }
        }
      } catch {
        // Isolate failing search provider so global search always succeeds
      }
    }

    // Rank title hits above snippet hits
    candidates.sort((a, b) => {
      const aTitle = q && a.title.toLowerCase().includes(q) ? 1 : 0;
      const bTitle = q && b.title.toLowerCase().includes(q) ? 1 : 0;
      return bTitle - aTitle;
    });

    // Deduplicate by pluginId+id
    const seen = new Set<string>();
    const results: SearchResultItem[] = [];
    for (const item of candidates) {
      const k = `${item.pluginId}:${item.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      results.push(item);
      if (results.length >= limit) break;
    }
    return results;
  }
}
