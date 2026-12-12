import { expect, it, vi } from 'vitest';
import * as api from '../apps/web/src/api';

it('previews without joining and only sends the trimmed invite', async () => {
  const request = vi.fn(async () => Response.json({ok:true,kind:'local',name:'Design',domain:'local.test'}));
  vi.stubGlobal('fetch',request);
  try {
    expect(api.previewTeamInvite).toBeTypeOf('function');
    expect((await api.previewTeamInvite('  NL-ABCD-1234  ')).name).toBe('Design');
    expect(request).toHaveBeenCalledTimes(1);
    expect(request).toHaveBeenCalledWith(expect.stringMatching(/org-invites\/preview$/),expect.objectContaining({body:'{"invite":"NL-ABCD-1234"}'}));
  } finally {vi.unstubAllGlobals()}
});
it('does not accept a successful HTML fallback as a verified team', async () => {
  vi.stubGlobal('fetch',async()=>new Response('<html>'));
  try {expect(api.previewTeamInvite).toBeTypeOf('function'); await expect(api.previewTeamInvite('x')).rejects.toThrow()} finally {vi.unstubAllGlobals()}
});
it('opens a verified team in this tab, not an async popup',async()=>{
  const assign=vi.fn(); const open=vi.fn();
  vi.stubGlobal('window',{location:{assign},open});
  const launchUrl='https://team.test/api/auth/federated-sso?ticket=test';
  vi.stubGlobal('fetch',async()=>Response.json({launchUrl,remoteDomain:'team.test',remoteBaseUrl:'https://team.test'}));
  try {await api.openFederatedOrgSeamless('1'); expect(assign).toHaveBeenCalledWith(launchUrl);expect(open).not.toHaveBeenCalled()} finally {vi.unstubAllGlobals()}
});
it('rejects a launch pointing away from the joined site',async()=>{
  vi.stubGlobal('window',{location:{assign:vi.fn()},open:vi.fn()});
  vi.stubGlobal('fetch',async()=>Response.json({launchUrl:'https://other.test/api/auth/federated-sso?ticket=t',remoteDomain:'team.test',remoteBaseUrl:'https://team.test'}));
  try {await expect(api.openFederatedOrgSeamless('1')).rejects.toThrow()} finally {vi.unstubAllGlobals()}
});
it('keeps invite intent separate from registration and ignores unrelated OAuth codes',()=>{
  expect(api.teamInviteFromSearch).toBeTypeOf('function');
  expect(api.teamInviteFromSearch('?inviteCode=NL-1234-ABCD')).toBe('NL-1234-ABCD');
  expect(api.teamInviteFromSearch('?code=oauth')).toBe('');
  expect(api.teamInviteFromSearch('?autoFedJoin=nl-fed%3A%2F%2Fhome.test%2FAB')).toBe('nl-fed://home.test/AB');
});
