import { expect, it, vi } from 'vitest';
import { createNebulaLoomServer } from '@nebulaloom/server';

it('previews local and signed remote invites without joining or creating shadow users', async () => {
  vi.stubEnv('NEBULALOOM_PUBLIC_SIGNUP', 'true');
  vi.stubEnv('NEBULALOOM_DEPLOYMENT_MODE', 'cloud-multi-tenant');
  vi.stubEnv('NEBULALOOM_FEDERATION_DEFAULT_OPEN', 'true');
  type Site = Awaited<ReturnType<typeof createNebulaLoomServer>>;
  const sites = new Map<string, Site>();
  let legacy = false;
  const bridge: typeof fetch = async (input, init) => {
    const url = new URL(input instanceof Request ? input.url : input);
    if (!legacy && url.pathname.endsWith('/org-invite-preview')) {
      expect(Object.keys(JSON.parse(String(init?.body)))).toEqual(['inviteCode']);
    }
    if (legacy && url.pathname === '/api/federation/v1/org-invite-preview') {
      return Response.json({ error: 'private upstream diagnostic' }, { status: 404 });
    }
    return sites.get(url.host)!.app.request(url.pathname, init);
  };
  const post = (site: Site, path: string, body: unknown, token = '', method = 'POST') =>
    site.app.request(path, { method, body: JSON.stringify(body), headers: {
      'content-type': 'application/json', ...(token && { authorization: `Bearer ${token}` }),
    } });
  const cookie = (res: Response) => res.headers.get('set-cookie')!.match(/nebulaloom_session=([^;]+)/)![1]!;
  async function setup(domain: string) {
    const site = await createNebulaLoomServer({ autoEnablePlugins: ['official.auth-org'], federationFetchFn: bridge });
    sites.set(domain, site);
    const token = cookie(await post(site, '/api/auth/setup-admin', {
      username: 'admin', displayName: 'Admin', password: 'AdminPassword123!',
    }));
    expect((await post(site, '/api/ops/federation', { federationEnabled: true, publicDomain: domain }, token, 'PUT')).status).toBe(200);
    return { site, token };
  }
  try {
    const a = await setup('host.example');
    const b = await setup('home.example');
    const founder = await post(a.site, '/api/auth/register', {
      email: 'alice@alpha.example', displayName: 'Alice', orgName: 'Alpha', password: 'AlphaPassword123!',
    });
    const { workspace } = await founder.json() as { workspace: { inviteCode: string; id: string } };
    const code = workspace.inviteCode;
    const accepted = await post(a.site, '/api/federation/org-invites/accept', {invite:code}, a.token);
    expect(accepted.status).toBe(200);
    const boot = await a.site.app.request('/api/bootstrap',{headers:{authorization:`Bearer ${a.token}`}});
    expect((await boot.json() as any).principal.workspaceId).toBe(workspace.id);
    const path = '/api/federation/org-invites/preview';
    const invite = `nl-fed://host.example/${code}`;
    const db = await a.site.kernel.db.createPluginDatabase('official.auth-org');
    const snapshot = async () => Promise.all(['users', 'workspace_memberships'].map(table => db.query(`SELECT COUNT(*) AS n FROM ${table}`)));
    const before = await snapshot();
    expect((await post(a.site, path, { invite })).status).toBe(401);
    expect((await post(a.site, '/api/federation/v1/org-invite-preview', { inviteCode: code })).status).toBe(401);
    for (const local of [code.toLowerCase(), `https://host.example/?fedInvite=${code}`]) {
      expect(await (await post(a.site, path, { invite: local }, a.token)).json()).toEqual({
        ok: true, kind: 'local', name: 'Alpha', domain: 'host.example',
      });
    }
    expect(await (await post(b.site, path, { invite }, b.token)).json()).toEqual({
      ok: true, kind: 'federated', name: 'Alpha', domain: 'host.example',
    });
    legacy = true;
    const unsupported = await post(b.site, path, { invite }, b.token);
    expect(unsupported.ok).toBe(false);
    expect(await unsupported.text()).not.toContain('private upstream diagnostic');
    legacy = false;
    expect(await snapshot()).toEqual(before);
    expect((await post(a.site, path, { invite: 'invalid' }, a.token)).ok).toBe(false);
    expect((await post(a.site, `/api/workspaces/${workspace.id}/federation-policy`, {
      allowExternalJoin: false, mode: 'closed',
    }, cookie(founder), 'PUT')).status).toBe(200);
    const denied = await post(b.site, path, { invite }, b.token);
    expect(denied.ok).toBe(false);
    expect(await denied.text()).not.toContain('Alpha');
  } finally {
    vi.unstubAllEnvs();
    await Promise.all([...sites.values()].map(site => site.kernel.db.close()));
  }
});
