# RFC-006: Multi-Tenant Cloud Isolation & Cross-Site Federation (`cap:federation/v1`)

- **Status**: Active Implementation (v0.1.12+)
- **Scope**: Kernel multi-workspace isolation, Workspace BYOK secrets, Global Cross-Org Collaboration (`__global__`), and Server-to-Server Encrypted Federation.

---

## 1. Design Principle: One Codebase, Three Roles, One Federated Network

NebulaLoom runs the exact same open-source codebase across three deployment roles controlled solely via environment configuration (`NEBULALOOM_DEPLOYMENT_MODE`):

| Deployment Mode | Typical Role | Workspace Lifecycle | Plugin & Model Governance |
| :--- | :--- | :--- | :--- |
| `self-hosted` (default) | Personal or enterprise private server | Persistent, owner-controlled | Full server-admin control; single-tenant workspaces inherit node-level plugin enablement seamlessly |
| `sandbox` | Public zero-signup trial (`test.nebulaloom.com`) | Isolated demo teams with configurable member cap & inactivity TTL | Global host pool read-only; workspace admins can toggle installed plugins & configure workspace BYOK models |
| `cloud-multi-tenant` | Persistent multi-organization cloud node | Persistent formal organizations, configurable per-workspace member & storage quotas | Strict separation of **Node-Level Install Pool** vs. **Workspace-Level Enablement & BYOK Secrets** |

---

## 2. Five Architectural Invariants

### Invariant 1 — Three-Layer Identity Decoupling
1. **Global Account (`@username@domain`)**: Owned by the user's home server; independent of any single employer/workspace.
2. **Workspace Membership (`(workspace_id, user_id, roles, department_id)`)**: A single account can belong to multiple workspaces simultaneously. Leaving or being removed from Workspace A revokes only Workspace A membership without deleting the global account or personal external contacts.
3. **Cross-Org / External Collaboration Scope (`GLOBAL_WORKSPACE_ID = '__global__'`)**: Carries personal contacts, cross-workspace direct messages, external collaborative groups, and controlled external shares, always filtered by explicit participant membership (`targetUserIds`).

### Invariant 2 — Node-Level Plugin Pool vs. Workspace-Level Enablement & BYOK Secrets
- **Node-Level (`core_plugin_state`)**: Controlled exclusively by server super-admins (`isServerAdmin` + `core.plugins.manage`). Controls which signed/verified plugin bundles are installed, enabled, or quarantined on the host.
- **Workspace-Level (`core_workspace_plugin_states`)**:
  ```sql
  CREATE TABLE core_workspace_plugin_states (
    workspace_id TEXT NOT NULL,
    plugin_id TEXT NOT NULL,
    enabled BOOLEAN NOT NULL DEFAULT TRUE,
    config_json TEXT NOT NULL DEFAULT '{}',
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    PRIMARY KEY (workspace_id, plugin_id)
  );
  ```
  - When no explicit row exists, a workspace inherits node-level `enabled` status (100% backward compatible).
  - Essential core plugins (`official.auth-org`) cannot be disabled at workspace scope.
  - Enforced uniformly across `getUiBootstrap` (`navItems`, `slots`, `intents`, `plugins`), `invokeAction`, `listRegisteredTools`, `AgentHarness`, and global search.
- **Workspace BYOK AI Models (`core_model_configs.workspace_id`)**:
  - Global fallback models carry `workspace_id = '__global__'`.
  - Workspace admins (`owner` / `admin`) can register, test, and delete their own workspace-scoped models (`workspace_id = actor.workspaceId`), with API keys encrypted under `ws:<workspaceId>:model:<canonicalId>` inside the kernel's AES-256-GCM Secret Vault.
  - Cross-workspace reads, tests, updates, or deletions are rejected with `PermissionDeniedError`.
- **Workspace Quotas**:
  - Storage quota (`NEBULALOOM_MAX_WORKSPACE_STORAGE_MB`) enforced atomically in `BlobStorageService.putObject()` (`HTTP 413 QuotaExceededError`), queryable via `GET /api/storage/quota`.
  - Member quota (`NEBULALOOM_MAX_WORKSPACE_MEMBERS`) enforced in `official.auth-org`.

### Invariant 3 — Unified Addressing & Transparent Routing (`__global__` vs. `cap:federation/v1`)
- Canonical user handle format: `@<username>@<domain>`.
- Same-server cross-organization collaboration (`targetDomain === localDomain`) routes locally via the `__global__` workspace bus with zero external HTTP calls.
- Cross-server collaboration (`targetDomain !== localDomain`) routes transparently through `official.federation` (`cap:federation/v1`).

### Invariant 4 — Host-Authoritative Model (Zero Split-Brain)
- **External / Federated Groups**: The group creator's home server (`hostDomain`) is the single authority for message sequence ordering, membership ACLs, recalls, and moderation. Member servers sign and forward new messages to `hostDomain`, which assigns the canonical sequence number and fans out signed delivery envelopes to all participating servers.
- **Controlled Cross-Org / Cross-Site Document Sharing**: Document contents remain exclusively in the origin workspace database. External recipients receive controlled access grants (`doc_external_grants`) or time-bounded signed tickets; revoking a grant on the origin server immediately terminates external access.

### Invariant 5 — Unambiguous External Trust Boundaries in UI
- All cross-organization and cross-server direct messages, groups, and document shares display prominent `[External / Cross-Org]` badges alongside the peer domain.
- External group composers render a persistent safety notice banner reminding participants that external members are present.
- Every server node exposes an instant kill switch (`federationEnabled = false`) plus domain `allowlistDomains` and `denylistDomains` policies for air-gapped deployments.

---

## 3. Federation Wire Protocol (`nebulaloom-fed/v1`)

1. **Instance Discovery (`GET /.well-known/nebulaloom-server`)**:
   - Returns `404` when `federationEnabled === false`.
   - Returns `{ protocol: "nebulaloom-fed/v1", domain, instanceFingerprint, publicKeyPem, endpoints: { inbox, directory } }` using the instance's persisted Ed25519 keypair (`kernel.ensureInstanceIdentity()`).
2. **Signed Inbox Delivery (`POST /api/federation/v1/inbox`)**:
   - Required headers:
     - `X-NebulaLoom-Fed-Origin`: Sender server domain
     - `X-NebulaLoom-Fed-Timestamp`: Unix epoch milliseconds (rejected if outside `±5 min` replay window)
     - `X-NebulaLoom-Fed-Nonce`: Cryptographic random nonce (deduplicated in persisted `federation_nonces` table)
     - `X-NebulaLoom-Fed-Sig`: Base64 Ed25519 signature over canonical string:
       `POST\n/api/federation/v1/inbox\n<timestamp>\n<nonce>\n<sha256(rawBody)>`
   - Verification order:
     1. Reject if `federationEnabled === false` (`403`).
     2. Enforce `denylistDomains` and `allowlistDomains` (`403`).
     3. Validate timestamp window (`±300s`) and nonce uniqueness (`401`/`409`).
     4. Fetch/cache sender public key from `https://<origin>/.well-known/nebulaloom-server` (with SSRF egress guard) and verify Ed25519 signature (`401`).
     5. Dispatch typed federation event (`friend.request`, `friend.accept`, `dm.message`, `group.invite`, `group.message`, `doc.share`, `doc.revoke`).
3. **Persistent Outbox Queue (`federation_outbox`)**:
   - All outbound federated deliveries are queued with exponential backoff retry (`pending` → `delivered` / `dead`) so temporary peer downtime never drops messages.
