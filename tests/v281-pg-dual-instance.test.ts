import { createRequire } from 'node:module';
import { afterEach, describe, expect, it } from 'vitest';
import { ExternalPostgresSqlBackend } from '@nebulaloom/kernel';
import { createNebulaLoomServer, type ServerBundle } from '@nebulaloom/server';
import type { DocsCapabilityV1 } from '@nebulaloom/protocol';

const PG_URL = process.env.NEBULALOOM_TEST_PG_URL?.trim();

describe.skipIf(!PG_URL)('NebulaLoom v2.8.1 Real PostgreSQL + Dual-Instance Reliability Gates (Gate 3 & Gate 4)', () => {
  const servers: ServerBundle[] = [];

  afterEach(async () => {
    while (servers.length > 0) await servers.pop()?.kernel.close();
  });

  async function makePgBackend(url: string) {
    const serverRequire = createRequire(new URL('../packages/server/package.json', import.meta.url));
    const pgMod = serverRequire('pg') as {
      Pool: new (opts: { connectionString: string; max?: number }) => ConstructorParameters<
        typeof ExternalPostgresSqlBackend
      >[0];
    };
    const pool = new pgMod.Pool({ connectionString: url, max: 16 });
    return new ExternalPostgresSqlBackend(pool, { enforceRoleIsolation: false });
  }

  async function reqJson<T = Record<string, unknown>>(
    bundle: ServerBundle,
    path: string,
    opts?: { method?: string; token?: string; body?: unknown }
  ): Promise<{ status: number; data: T }> {
    const headers: Record<string, string> = {};
    if (opts?.token) headers.Authorization = `Bearer ${opts.token}`;
    if (opts?.body !== undefined) headers['Content-Type'] = 'application/json';
    const res = await bundle.app.request(path, {
      method: opts?.method ?? 'GET',
      headers,
      body: opts?.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
    const data = (await res.json().catch(() => ({}))) as T;
    return { status: res.status, data };
  }

  async function invoke(
    bundle: ServerBundle,
    token: string,
    pluginId: string,
    action: string,
    payload: Record<string, unknown> = {}
  ) {
    return reqJson<{ result?: Record<string, unknown>; error?: string; code?: string; conflict?: Record<string, unknown> }>(
      bundle,
      `/api/plugins/${pluginId}/actions/${action}`,
      { method: 'POST', token, body: payload }
    );
  }

  it('Gate 3 & Gate 4 on Real PostgreSQL across TWO independent NebulaLoomServer instances: 32-way concurrent doc CAS, cross-instance post-commit ACL revocation & at-most-once AI approval/PM execution', async () => {
    // Boot Instance A first to initialize schema & bootstrap admin, then boot Instance B against the SAME PostgreSQL DB!
    const serverA = await createNebulaLoomServer({ dbBackend: await makePgBackend(PG_URL!) });
    servers.push(serverA);
    const localOwnerA = (await serverA.kernel.resolvePrincipal())!;
    await serverA.kernel.enablePlugin('official.auth-org', localOwnerA);

    const adminSess = await serverA.kernel.invokeAction<{
      token: string;
      principal: { id: string; workspaceId: string };
    }>(
      'official.auth-org',
      'setup_admin',
      { username: 'pg_dual_admin', displayName: 'PG Dual Admin', password: 'AdminPassword123' },
      localOwnerA
    );
    const adminToken = adminSess.token;
    const workspaceId = adminSess.principal.workspaceId;

    // Boot Instance B pointing at the EXACT SAME PostgreSQL database (independent memory, independent connection pool!)
    // Instance B automatically rehydrates enabled plugins (including official.auth-org) from shared PostgreSQL!
    const serverB = await createNebulaLoomServer({ dbBackend: await makePgBackend(PG_URL!) });
    servers.push(serverB);
    expect(serverB.kernel.getPlugin('official.auth-org')?.status).toBe('enabled');

    // Create Alice & Bob on Instance A
    const createMember = async (username: string, displayName: string, roles = ['member']) => {
      const res = await invoke(serverA, adminToken, 'official.auth-org', 'create_user', {
        username,
        displayName,
        password: 'MemberPassword123',
        roles,
      });
      expect(res.status).toBe(200);
      const userId = String((res.data.result?.user as { id: string }).id);
      const login = await reqJson<{ session: { token: string } }>(serverB, '/api/auth/login', {
        method: 'POST',
        body: { username, password: 'MemberPassword123', workspaceId },
      });
      expect(login.status).toBe(200);
      return { userId, token: login.data.session.token };
    };

    const alice = await createMember('pg_alice', 'PG Alice', ['manager']);
    const bob = await createMember('pg_bob', 'PG Bob', ['member']);

    // ==================== Gate 4a: 32-way concurrent saves across Instance A & Instance B on real PG ====================
    const createdDoc = await invoke(serverA, adminToken, 'official.docs', 'create_doc', {
      title: 'PG Dual-Instance CAS Spec',
      contentMd: '# Initial v1\n\nSecret keyword: PG_DUAL_SECRET_7741',
    });
    expect(createdDoc.status).toBe(200);
    const docId = String((createdDoc.data.result?.doc as { id: string }).id);

    await invoke(serverA, adminToken, 'official.docs', 'update_share_settings', {
      docId,
      shareScope: 'restricted',
    });
    await invoke(serverA, adminToken, 'official.docs', 'upsert_doc_collaborator', {
      docId,
      userId: alice.userId,
      accessLevel: 'edit',
    });
    await invoke(serverA, adminToken, 'official.docs', 'upsert_doc_collaborator', {
      docId,
      userId: bob.userId,
      accessLevel: 'edit',
    });

    // Fire 32 concurrent saves: 16 routed to serverA, 16 routed to serverB!
    const saves32 = await Promise.all(
      Array.from({ length: 32 }, (_, idx) => {
        const targetServer = idx % 2 === 0 ? serverA : serverB;
        const token = idx % 2 === 0 ? alice.token : bob.token;
        return invoke(targetServer, token, 'official.docs', 'update_doc', {
          docId,
          title: 'PG Dual-Instance CAS Spec',
          contentMd: `# Dual Writer #${idx}\n\nSecret keyword: PG_DUAL_SECRET_7741`,
          expectedVersion: 1,
          preferredSource: 'markdown',
        });
      })
    );
    expect(saves32.filter((r) => r.status === 200)).toHaveLength(1);
    expect(saves32.filter((r) => r.status === 409)).toHaveLength(31);

    // Verify revision history on Instance B matches exact versions [1, 2] with zero orphan rows
    const docOnB = await invoke(serverB, adminToken, 'official.docs', 'get_doc', { docId });
    expect((docOnB.data.result?.doc as { version: number }).version).toBe(2);
    const revsOnB = (docOnB.data.result?.revisions as Array<{ version: number }>) ?? [];
    expect(revsOnB.map((r) => r.version).sort((a, b) => a - b)).toEqual([1, 2]);

    // ==================== Gate 4b: Cross-Instance Post-Commit ACL Revocation ====================
    // Confirm Bob sees doc on Instance B BEFORE revocation
    const searchBBefore = await reqJson<{ results: Array<{ id: string }> }>(
      serverB,
      '/api/search?q=PG_DUAL_SECRET_7741',
      { token: bob.token }
    );
    expect(searchBBefore.data.results.some((r) => r.id === `doc:${docId}`)).toBe(true);

    // Revoke Bob on Instance A!
    const revokeOnA = await invoke(serverA, adminToken, 'official.docs', 'remove_doc_collaborator', {
      docId,
      userId: bob.userId,
    });
    expect(revokeOnA.status).toBe(200);

    // Immediately read on Instance B across Global Search, AI Search, cap:docs/v1, and get_doc -> ZERO unauthorized hits!
    const searchBAfter = await reqJson<{ results: Array<{ id: string }> }>(
      serverB,
      '/api/search?q=PG_DUAL_SECRET_7741',
      { token: bob.token }
    );
    expect(searchBAfter.data.results.some((r) => r.id === `doc:${docId}`)).toBe(false);

    const bobPrincipalB = (await serverB.kernel.resolvePrincipal(bob.token))!;
    const bobSessionB = serverB.agentHarness.getOrCreateSession(bobPrincipalB);
    const aiSearchBAfter = await serverB.agentHarness.invokeToolWithGuard(
      bobSessionB,
      bobPrincipalB,
      'official.docs.search_docs',
      { query: 'PG_DUAL_SECRET_7741' }
    );
    expect(aiSearchBAfter.status).toBe('executed');
    if (aiSearchBAfter.status === 'executed') {
      expect(((aiSearchBAfter.result as { docs?: Array<{ id: string }> }).docs ?? []).some((d) => d.id === docId)).toBe(
        false
      );
    }

    const docsCapB = serverB.kernel.getCapability<DocsCapabilityV1>('cap:docs/v1')!;
    expect(
      (await docsCapB.searchDocuments({ workspaceId, query: 'PG_DUAL_SECRET_7741', principal: bobPrincipalB })).some(
        (d) => d.id === docId
      )
    ).toBe(false);
    expect((await invoke(serverB, bob.token, 'official.docs', 'get_doc', { docId })).status).toBe(403);

    // ==================== Gate 3: Cross-Instance At-Most-Once AI Approval & AI PM Execution ====================
    // 1. Enable HITL on Instance A -> create approval ticket on Instance A -> concurrently approve on A & B!
    await reqJson(serverA, '/api/enterprise/governance/policy', {
      method: 'PUT',
      token: adminToken,
      body: { requireHitlForAiActions: true },
    });
    const alicePrincipalA = (await serverA.kernel.resolvePrincipal(alice.token))!;
    const alicePrincipalB = (await serverB.kernel.resolvePrincipal(alice.token))!;
    const sessA = serverA.agentHarness.getOrCreateSession(alicePrincipalA);
    const hitlTicket = await serverA.agentHarness.invokeToolWithGuard(
      sessA,
      alicePrincipalA,
      'official.tasks.create_task',
      { title: 'Dual-Instance At-Most-Once Task', priority: 'high' }
    );
    expect(hitlTicket.status).toBe('pending_approval');
    if (hitlTicket.status !== 'pending_approval') throw new Error('Expected pending_approval');

    const dualTicketApprove = await Promise.allSettled([
      serverA.agentHarness.resolveApprovalTicket(hitlTicket.ticket.ticketId, 'approve', alicePrincipalA, {
        expectedArgsHash: hitlTicket.ticket.argsHash,
      }),
      serverB.agentHarness.resolveApprovalTicket(hitlTicket.ticket.ticketId, 'approve', alicePrincipalB, {
        expectedArgsHash: hitlTicket.ticket.argsHash,
      }),
    ]);
    expect(dualTicketApprove.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(dualTicketApprove.filter((r) => r.status === 'rejected')).toHaveLength(1);

    // 2. Create AI PM proposal on Instance A -> concurrently approve on Instance A & Instance B -> strictly 1 succeeds!
    const projRes = await reqJson<{ project: { id: string } }>(serverA, '/api/projects', {
      method: 'POST',
      token: adminToken,
      body: { name: 'PG Dual-Instance AI PM Project' },
    });
    const projectId = projRes.data.project.id;
    const propRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      serverA,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '跨实例原子任务一；跨实例原子任务二' } }
    );
    const prop = propRes.data.proposal;

    const dualPmApprove = await Promise.all([
      reqJson(serverA, `/api/projects/${projectId}/ai-pm/proposals/${prop.id}/approve`, {
        method: 'POST',
        token: adminToken,
        body: { expectedArgsHash: prop.argsHash },
      }),
      reqJson(serverB, `/api/projects/${projectId}/ai-pm/proposals/${prop.id}/approve`, {
        method: 'POST',
        token: adminToken,
        body: { expectedArgsHash: prop.argsHash },
      }),
    ]);
    expect(dualPmApprove.filter((r) => r.status === 200)).toHaveLength(1);
    expect(dualPmApprove.filter((r) => r.status === 409)).toHaveLength(1);

    // 3. Gate A (OpenClaw P0-01): Dual-instance concurrent `/resume` on a `partial` proposal!
    //    Create a 3-task proposal, fail item #2 on Instance A so status='partial', then fire CONCURRENT `/resume`
    //    on BOTH Instance A and Instance B simultaneously -> strictly 1 wins lease (200), 1 blocked (409),
    //    AND directly verify DB business table + ledger + resource links have EXACTLY 3 tasks (ZERO duplicates)!
    const propResumeRes = await reqJson<{ proposal: { id: string; argsHash: string } }>(
      serverA,
      `/api/projects/${projectId}/ai-pm/propose`,
      { method: 'POST', token: adminToken, body: { mode: 'extract_tasks', prompt: '双实例恢复一；双实例恢复二；双实例恢复三' } }
    );
    const propResume = propResumeRes.data.proposal;

    const origInvokeA = serverA.kernel.invokeAction.bind(serverA.kernel);
    let cntA = 0;
    serverA.kernel.invokeAction = (async (pluginId: string, action: string, payload: Record<string, unknown>, principal) => {
      if (pluginId === 'official.tasks' && action === 'create_task') {
        cntA += 1;
        if (cntA === 2) throw new Error('Transient outage on Instance A item #2');
      }
      return origInvokeA(pluginId, action, payload, principal);
    }) as typeof serverA.kernel.invokeAction;

    const partRes = await reqJson<{ proposal: { status: string } }>(
      serverA,
      `/api/projects/${projectId}/ai-pm/proposals/${propResume.id}/approve`,
      { method: 'POST', token: adminToken, body: { expectedArgsHash: propResume.argsHash } }
    );
    serverA.kernel.invokeAction = origInvokeA;
    expect(partRes.status).toBe(200);
    expect(partRes.data.proposal.status).toBe('partial');

    // Concurrent /resume across Instance A and Instance B!
    const dualResume = await Promise.all([
      reqJson<{ proposal: { status: string; verificationStatus: string } }>(
        serverA,
        `/api/projects/${projectId}/ai-pm/proposals/${propResume.id}/resume`,
        { method: 'POST', token: adminToken }
      ),
      reqJson<{ proposal: { status: string; verificationStatus: string } }>(
        serverB,
        `/api/projects/${projectId}/ai-pm/proposals/${propResume.id}/resume`,
        { method: 'POST', token: adminToken }
      ),
    ]);
    // Either strictly 1x 200 + 1x 409 (overlap rejected by lease), OR if one finishes fast the second gets idempotent 200;
    // in ALL timing interleavings, business table + ledger + resource links MUST contain EXACTLY 3 tasks!
    expect(dualResume.some((r) => r.status === 200)).toBe(true);
    expect(dualResume.every((r) => r.status === 200 || r.status === 409)).toBe(true);

    const ledgerFinal = await serverB.kernel.db.backend.coreQuery<{
      item_index: number;
      status: string;
      target_resource_id: string;
    }>(
      `SELECT item_index, status, target_resource_id FROM core_project_ai_proposal_items WHERE proposal_id = $1 ORDER BY item_index ASC`,
      [propResume.id]
    );
    expect(ledgerFinal).toHaveLength(3);
    expect(ledgerFinal.every((r) => r.status === 'verified' && Boolean(r.target_resource_id))).toBe(true);

    const taskIdsFinal = ledgerFinal.map((r) => r.target_resource_id);
    const exactTasksFinal = await invoke(serverB, adminToken, 'official.tasks', 'get_tasks_by_ids', {
      taskIds: taskIdsFinal,
    });
    expect((exactTasksFinal.data.result?.tasks as Array<{ id: string }>) ?? []).toHaveLength(3);

    // Check total rows matching those titles in official.tasks (ZERO duplicate tasks created!)
    for (const title of ['双实例恢复一', '双实例恢复二', '双实例恢复三']) {
      const searchRes = await invoke(serverB, adminToken, 'official.tasks', 'list_tasks', { search: title });
      expect((searchRes.data.result?.tasks as Array<{ id: string }>) ?? []).toHaveLength(1);
    }

    const activeLinksFinal = await serverB.kernel.db.backend.coreQuery<{ resource_id: string }>(
      `SELECT resource_id FROM core_project_resources WHERE project_id = $1 AND resource_type = 'task' AND revoked = FALSE AND resource_id IN ($2, $3, $4)`,
      [projectId, taskIdsFinal[0], taskIdsFinal[1], taskIdsFinal[2]]
    );
    expect(activeLinksFinal).toHaveLength(3);

    // Also verify live `executing` lease CANNOT be stolen by Instance B before expiry, and CAN be taken over after expiry!
    await serverA.kernel.db.backend.coreQuery(
      `UPDATE core_project_ai_proposals
       SET status = 'executing', execution_token = 'exec_live_owner', execution_lease_expires_at = NOW() + INTERVAL '60 seconds'
       WHERE id = $1`,
      [propResume.id]
    );
    const blockedSteal = await reqJson(
      serverB,
      `/api/projects/${projectId}/ai-pm/proposals/${propResume.id}/resume`,
      { method: 'POST', token: adminToken }
    );
    expect(blockedSteal.status).toBe(409);

    // Expire lease -> Instance B cleanly takes over and finishes idempotently (0 duplicates!)
    await serverA.kernel.db.backend.coreQuery(
      `UPDATE core_project_ai_proposals
       SET execution_lease_expires_at = NOW() - INTERVAL '5 seconds'
       WHERE id = $1`,
      [propResume.id]
    );
    const expiredTakeover = await reqJson<{ proposal: { status: string; verificationStatus: string } }>(
      serverB,
      `/api/projects/${projectId}/ai-pm/proposals/${propResume.id}/resume`,
      { method: 'POST', token: adminToken }
    );
    expect(expiredTakeover.status).toBe(200);
    expect(expiredTakeover.data.proposal.status).toBe('approved');
    expect(expiredTakeover.data.proposal.verificationStatus).toBe('verified');

    // 4. Real PostgreSQL lock-wait crossing lease deadline (`clock_timestamp()` vs transaction-start `NOW()`):
    //    Seed a fence row, lock it `FOR UPDATE` in an independent PG connection for 1.2s, start `create_task`
    //    with a lease expiring in 0.5s (so `BEGIN` / `NOW()` is BEFORE deadline, while lock acquisition happens
    //    AFTER deadline!). PostgreSQL `clock_timestamp()` MUST atomically reject the INSERT (0 rows written)!
    const adminPrincipalA = (await serverA.kernel.resolvePrincipal(adminToken))!;
    const lockFenceKey = 'aipm_pg_lock_wait_fence';
    await serverA.kernel.invokeAction(
      'official.tasks',
      'advance_fence_epoch',
      { fenceKey: lockFenceKey, epoch: 1 },
      adminPrincipalA
    );
    const [fenceSchemaRow] = await serverA.kernel.db.backend.coreQuery<{ table_schema: string }>(
      `SELECT table_schema FROM information_schema.tables WHERE table_name = 'task_fence_epochs' LIMIT 1`
    );
    const fenceSchema = fenceSchemaRow!.table_schema;
    const serverRequire = createRequire(new URL('../packages/server/package.json', import.meta.url));
    const { Client } = serverRequire('pg') as {
      Client: new (opts: { connectionString: string }) => {
        connect(): Promise<void>;
        query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>> }>;
        end(): Promise<void>;
      };
    };
    const lockClient = new Client({ connectionString: PG_URL! });
    await lockClient.connect();
    try {
      await lockClient.query('BEGIN');
      await lockClient.query(`SELECT * FROM "${fenceSchema}".task_fence_epochs WHERE fence_key = $1 FOR UPDATE`, [
        lockFenceKey,
      ]);
      const deadlineRow = await lockClient.query(
        `SELECT (clock_timestamp() + INTERVAL '500 milliseconds')::text AS dl`
      );
      const shortDeadline = String(deadlineRow.rows[0]!.dl);

      // Start create_task BEFORE deadline (transaction BEGIN occurs while deadline is still in the future),
      // so it blocks waiting for the row lock on `task_fence_epochs`!
      const blockedWritePromise = serverB.kernel.invokeAction(
        'official.tasks',
        'create_task',
        {
          idempotencyKey: `${lockFenceKey}:task:0`,
          fenceKey: lockFenceKey,
          fenceEpoch: 1,
          fenceLeaseExpiresAt: shortDeadline,
          title: '锁等待跨期必须拦截任务',
        },
        adminPrincipalA
      );

      // Hold the row lock across the 500ms lease deadline (1100ms > 500ms)
      await new Promise((r) => setTimeout(r, 1100));
      await lockClient.query('COMMIT');

      // Once lock is released, `clock_timestamp()` > shortDeadline -> PostgreSQL MUST reject atomically!
      await expect(blockedWritePromise).rejects.toThrow(/围栏拦截|过期/);
      const checkAfterLock = await invoke(serverB, adminToken, 'official.tasks', 'list_tasks', {
        search: '锁等待跨期必须拦截任务',
      });
      expect((checkAfterLock.data.result?.tasks as Array<{ id: string }>) ?? []).toHaveLength(0);
    } finally {
      await lockClient.end().catch(() => {});
    }
  });

  it('P1-2 Real PostgreSQL Dual-Connection READ COMMITTED Interleaving: peer_left version CAS MUST abort when concurrent callee heartbeat commits first', async () => {
    const serverA = await createNebulaLoomServer({ dbBackend: await makePgBackend(PG_URL!) });
    servers.push(serverA);

    const serverRequire = createRequire(new URL('../packages/server/package.json', import.meta.url));
    const { Client } = serverRequire('pg') as {
      Client: new (opts: { connectionString: string }) => {
        connect(): Promise<void>;
        query(sql: string, params?: unknown[]): Promise<{ rows: Array<Record<string, unknown>>; rowCount: number }>;
        end(): Promise<void>;
      };
    };

    const rtcSchema = 'plugin_official_rtc_tytalk';
    const mtgId = `tymtg_pg_race_${Date.now()}`;
    const connH = new Client({ connectionString: PG_URL! });
    const connE = new Client({ connectionString: PG_URL! });
    await Promise.all([connH.connect(), connE.connect()]);

    try {
      // Seed an active 1-on-1 call at state_version=2 where caller is fresh and callee lease is stale (>16s old)
      await connH.query(
        `INSERT INTO "${rtcSchema}".meetings
         (id, workspace_id, channel_id, tytalk_room_id, room_name, profile, slot_count, base_url, host_id, host_name, status, call_type, mode, state_version)
         VALUES ($1, 'ws_default', 'chn_dm_pg', 'rm_pg_race', 'PG并发交错验证', 'av_meeting', 8, 'https://api.tytalk.cc', 'usr_caller', 'Caller', 'active', 'audio', 'call', 2)`,
        [mtgId]
      );
      await connH.query(
        `INSERT INTO "${rtcSchema}".meeting_participants (meeting_id, user_id, last_seen_at)
         VALUES ($1, 'usr_caller', NOW()), ($1, 'usr_callee', NOW() - INTERVAL '30 seconds')`,
        [mtgId]
      );

      // T1–T2 (Connection H — Callee heartbeat renewal under READ COMMITTED):
      // Locks meetings row, bumps state_version 2 -> 3, updates callee last_seen_at = NOW(), NOT YET COMMITTED!
      await connH.query('BEGIN');
      await connH.query(
        `WITH active_mtg AS (
           UPDATE "${rtcSchema}".meetings
           SET state_version = state_version + 1
           WHERE id = $1 AND status = 'active'
           RETURNING id
         )
         INSERT INTO "${rtcSchema}".meeting_participants (meeting_id, user_id, last_seen_at)
         SELECT id, 'usr_callee', NOW() FROM active_mtg
         ON CONFLICT (meeting_id, user_id) DO UPDATE SET last_seen_at = EXCLUDED.last_seen_at`,
        [mtgId]
      );

      // T3–T4 (Connection E — Caller peer_left CAS observing stale expectedVersion=2):
      // Takes its statement snapshot BEFORE H commits (sees only 1 active lease!), then BLOCKS on H's row lock!
      let eSettled = false;
      const cutoffIso = new Date(Date.now() - 16_000).toISOString();
      const endPromise = connE
        .query(
          `UPDATE "${rtcSchema}".meetings
           SET status = 'ended', end_reason = 'peer_left', ended_at = NOW(), state_version = state_version + 1
           WHERE id = $1
             AND status = 'active'
             AND state_version = $2::bigint
             AND NOT EXISTS (
               SELECT 1 FROM "${rtcSchema}".call_invites ci
               WHERE ci.meeting_id = meetings.id AND ci.status = 'ringing'
             )
             AND (
               SELECT COUNT(*) FROM "${rtcSchema}".meeting_participants mp
               WHERE mp.meeting_id = meetings.id
                 AND mp.last_seen_at IS NOT NULL
                 AND mp.last_seen_at > $3::timestamptz
             ) <= 1
           RETURNING id, status, state_version`,
          [mtgId, 2, cutoffIso]
        )
        .then((res) => {
          eSettled = true;
          return res;
        });

      // Verify E is genuinely blocked waiting on H's PostgreSQL row lock
      await new Promise((r) => setTimeout(r, 120));
      expect(eSettled).toBe(false);

      // T5: Connection H commits (state_version=3, 2 live participants)!
      await connH.query('COMMIT');

      // T6–T7: Connection E unblocks under PostgreSQL READ COMMITTED EPQ ->
      // state_version = 2 fails against committed state_version = 3 -> 0 rows updated!
      const endRes = await endPromise;
      expect(endRes.rows).toHaveLength(0);

      const finalRow = await connE.query(
        `SELECT status, state_version FROM "${rtcSchema}".meetings WHERE id = $1`,
        [mtgId]
      );
      expect(finalRow.rows[0]?.status).toBe('active');
      expect(Number(finalRow.rows[0]?.state_version)).toBe(3);

      // P0-2 R5 Dual-Instance Real PostgreSQL Idempotent End System Message:
      // Two independent NebulaLoomServer instances concurrently compensating the same ended meeting
      // MUST insert EXACTLY 1 message row in PostgreSQL!
      const serverB = await createNebulaLoomServer({ dbBackend: await makePgBackend(PG_URL!) });
      servers.push(serverB);
      const capA = serverA.kernel.getCapability<{
        sendTextMessage: (input: {
          channelId: string;
          senderId: string;
          text?: string;
          idempotencyKey?: string;
        }) => Promise<{ messageId: string; seq: number }>;
      }>('cap:messaging/v1')!;
      const capB = serverB.kernel.getCapability<{
        sendTextMessage: (input: {
          channelId: string;
          senderId: string;
          text?: string;
          idempotencyKey?: string;
        }) => Promise<{ messageId: string; seq: number }>;
      }>('cap:messaging/v1')!;
      const pgIdemKey = `rtc_tytalk_end_msg:${mtgId}`;
      const [resA, resB] = await Promise.all([
        capA.sendTextMessage({
          channelId: 'chn_general',
          senderId: 'system',
          text: '📹 PG 双实例并发幂等验证',
          idempotencyKey: pgIdemKey,
        }),
        capB.sendTextMessage({
          channelId: 'chn_general',
          senderId: 'system',
          text: '📹 PG 双实例并发幂等验证',
          idempotencyKey: pgIdemKey,
        }),
      ]);
      expect(resA.messageId).toBe(resB.messageId);
      const pgMsgs = await connH.query(
        `SELECT id FROM "plugin_official_im".messages WHERE id = $1`,
        [resA.messageId]
      );
      expect(pgMsgs.rows).toHaveLength(1);
    } finally {
      await connH.query('ROLLBACK').catch(() => {});
      await connH.query(`DELETE FROM "${rtcSchema}".meeting_participants WHERE meeting_id = $1`, [mtgId]).catch(() => {});
      await connH.query(`DELETE FROM "${rtcSchema}".meetings WHERE id = $1`, [mtgId]).catch(() => {});
      await Promise.all([connH.end().catch(() => {}), connE.end().catch(() => {})]);
    }
  });
});
