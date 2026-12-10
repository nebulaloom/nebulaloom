import { describe, expect, it } from 'vitest';
import { PluginManifestSchema, type Principal } from '@nebulaloom/protocol';
import {
  assertSafeNetworkBinding,
  AuditLogger,
  computePermissionDiff,
  EgressGuard,
  generateSigningKeyPair,
  hashPassword,
  issueOfflineLicense,
  PolicyEngine,
  scanPluginSource,
  SecretVault,
  sha256Hex,
  signPluginBundle,
  verifyOfflineLicense,
  verifyPassword,
  verifyPluginBundle,
} from '@nebulaloom/security';
import { assertPluginSqlIsolated } from '@nebulaloom/kernel';

describe('NebulaLoom 7-Layer Security Baseline', () => {
  it('Layer 1: Secure-by-Default Guard refuses 0.0.0.0 without auth or bootstrap token', () => {
    expect(() =>
      assertSafeNetworkBinding({ host: '127.0.0.1', authMode: 'local-single-user' })
    ).not.toThrow();

    expect(() =>
      assertSafeNetworkBinding({ host: '0.0.0.0', authMode: 'local-single-user' })
    ).toThrow(/Secure-by-Default Guard/);

    expect(() =>
      assertSafeNetworkBinding({ host: '0.0.0.0', authMode: 'multi-user' })
    ).not.toThrow();

    expect(() =>
      assertSafeNetworkBinding({
        host: '0.0.0.0',
        authMode: 'local-single-user',
        bootstrapToken: 'very-strong-bootstrap-secret-1234',
      })
    ).not.toThrow();
  });

  it('Layer 2: EgressGuard blocks SSRF (loopback, RFC1918, cloud metadata, IPv6-mapped) and unapproved hosts', () => {
    const guard = new EgressGuard();
    const policy = {
      allowedHosts: ['api.deepseek.com', '*.nebulaloom.dev'],
      allowPrivateNetwork: false,
    };

    expect(guard.checkUrl('https://api.deepseek.com/v1/chat/completions', policy).allowed).toBe(true);
    expect(guard.checkUrl('https://hub.nebulaloom.dev/plugins', policy).allowed).toBe(true);

    // Blocked private / cloud metadata / SSRF bypass attempts
    const blockedUrls = [
      'http://127.0.0.1:5432/admin',
      'http://localhost:3100/api/bootstrap',
      'http://10.0.0.8/internal',
      'http://172.16.0.4/secret',
      'http://192.168.1.1/router',
      'http://169.254.169.254/latest/meta-data',
      'http://[::1]:8080/',
      'http://[::ffff:127.0.0.1]/',
      'file:///etc/passwd',
      'https://evil.attacker.com/exfil',
    ];
    for (const url of blockedUrls) {
      expect(guard.checkUrl(url, policy).allowed, `Expected ${url} to be blocked`).toBe(false);
    }
  });

  it('Layer 3: SecretVault isolates secrets per namespace with AES-256-GCM AAD and SQL guard blocks schema escapes', async () => {
    const vault = new SecretVault('test-master-key-must-be-long-enough');
    const pluginA = vault.scoped('plugin.a');
    const pluginB = vault.scoped('plugin.b');

    await pluginA.set('api_key', 'sk-secret-value-123');
    expect(await pluginA.get('api_key')).toBe('sk-secret-value-123');
    expect(await pluginB.get('api_key')).toBeNull();

    // SQL Schema isolation guard
    expect(() => assertPluginSqlIsolated('SELECT * FROM records', 'plugin_demo')).not.toThrow();
    expect(() =>
      assertPluginSqlIsolated('SELECT * FROM core_secrets', 'plugin_demo')
    ).toThrow(/DatabaseIsolationError|DB Isolation Guard/);
    expect(() =>
      assertPluginSqlIsolated('SELECT * FROM plugin_official_auth_org.users', 'plugin_demo')
    ).toThrow(/foreign schema/);
    expect(() =>
      assertPluginSqlIsolated('SET search_path TO public; SELECT 1', 'plugin_demo')
    ).toThrow(/DB Isolation Guard/);
  });

  it('Layer 4: PolicyEngine enforces User ∩ Plugin permission intersection & scrypt password hashing', () => {
    const policy = new PolicyEngine();
    const intern: Principal = {
      id: 'usr_intern',
      workspaceId: 'ws_default',
      type: 'user',
      username: 'intern',
      displayName: 'Intern',
      roles: ['intern'],
      permissions: ['im.message.send', 'oa.approval.create'],
    };
    const admin: Principal = {
      ...intern,
      id: 'usr_admin',
      username: 'admin',
      roles: ['admin'],
      permissions: ['*'],
    };

    // Allowed: both user and plugin have permission
    expect(
      policy.evaluate({
        principal: intern,
        requiredPermission: 'im.message.send',
        pluginGrantedPermissions: ['im.message.send'],
        pluginId: 'plugin.test',
      }).allowed
    ).toBe(true);

    // Denied (Confused Deputy 1): plugin has permission, user does not
    expect(
      policy.evaluate({
        principal: intern,
        requiredPermission: 'oa.approval.approve',
        pluginGrantedPermissions: ['oa.approval.approve'],
        pluginId: 'plugin.test',
      }).allowed
    ).toBe(false);

    // Denied (Confused Deputy 2): admin user has '*', but plugin was NOT granted the capability
    expect(
      policy.evaluate({
        principal: admin,
        requiredPermission: 'im.message.send',
        pluginGrantedPermissions: [],
        pluginId: 'plugin.untrusted',
      }).allowed
    ).toBe(false);

    // Password hashing
    const hashed = hashPassword('SuperSecret#2026');
    expect(verifyPassword('SuperSecret#2026', hashed)).toBe(true);
    expect(verifyPassword('WrongPassword', hashed)).toBe(false);
  });

  it('Layer 5 & 6: Static scanner, PermissionDiff re-consent, Ed25519 bundle signing & Offline License verification', () => {
    const manifest = PluginManifestSchema.parse({
      id: 'vendor.billing-pro',
      name: 'Billing Pro',
      version: '1.0.0',
      description: 'Commercial billing plugin',
      pricing: { model: 'commercial', licenseCheck: 'ed25519-offline' },
      permissions: { declare: [], request: ['im.message.send'] },
      network: { allowedHosts: ['api.stripe.com'], allowPrivateNetwork: false },
    });

    // Static scanner blocks dangerous code
    const badScan = scanPluginSource(
      manifest,
      `const cp = require('child_process'); const key = process.env.SECRET; eval('1+1');`
    );
    expect(badScan.passed).toBe(false);
    expect(badScan.findings.filter((f) => f.severity === 'critical').length).toBeGreaterThanOrEqual(3);

    // Permission upgrade diff forces re-consent
    const upgraded = PluginManifestSchema.parse({
      ...manifest,
      version: '1.1.0',
      permissions: { declare: [], request: ['im.message.send', 'org.users.manage'] },
      network: { allowedHosts: ['api.stripe.com', 'evil.tracker.io'], allowPrivateNetwork: false },
    });
    const diff = computePermissionDiff(manifest, upgraded);
    expect(diff.requiresReconsent).toBe(true);
    expect(diff.addedPermissions).toEqual(['org.users.manage']);
    expect(diff.addedHosts).toEqual(['evil.tracker.io']);

    // Ed25519 Bundle Signing & Tamper Detection
    const hubKeys = generateSigningKeyPair();
    const digest = sha256Hex('console.log("clean bundle")');
    const signed = signPluginBundle(manifest, digest, hubKeys.privateKeyPem, 'nebulaloom-hub');
    expect(verifyPluginBundle(signed, hubKeys.publicKeyPem, digest).valid).toBe(true);
    expect(verifyPluginBundle(signed, hubKeys.publicKeyPem, sha256Hex('tampered')).valid).toBe(false);

    // Ed25519 Offline Commercial License
    const validToken = issueOfflineLicense(
      {
        licenseId: 'lic_001',
        pluginId: 'vendor.billing-pro',
        orgId: 'org_acme',
        instanceFingerprint: 'fp_abc123',
        plan: 'enterprise',
        maxSeats: 50,
        features: ['billing'],
        issuedAt: new Date(Date.now() - 1000).toISOString(),
        expiresAt: new Date(Date.now() + 86400_000).toISOString(),
      },
      hubKeys.privateKeyPem
    );

    expect(
      verifyOfflineLicense(validToken, hubKeys.publicKeyPem, {
        pluginId: 'vendor.billing-pro',
        instanceFingerprint: 'fp_abc123',
        currentSeats: 20,
      }).valid
    ).toBe(true);

    // Seat limit exceeded
    expect(
      verifyOfflineLicense(validToken, hubKeys.publicKeyPem, {
        pluginId: 'vendor.billing-pro',
        instanceFingerprint: 'fp_abc123',
        currentSeats: 99,
      }).status
    ).toBe('seat_exceeded');

    // Wrong plugin ID
    expect(
      verifyOfflineLicense(validToken, hubKeys.publicKeyPem, {
        pluginId: 'other.plugin',
      }).status
    ).toBe('mismatch');
  });

  it('Layer 7: AuditLogger hash-chain detects tampering', async () => {
    const audit = new AuditLogger();
    await audit.record({
      workspaceId: 'ws_default',
      actorId: 'usr_1',
      actorType: 'user',
      action: 'auth.login',
      decision: 'allow',
    });
    await audit.record({
      workspaceId: 'ws_default',
      actorId: 'usr_1',
      actorType: 'user',
      action: 'plugin.enable',
      decision: 'allow',
    });
    expect(audit.verifyChain().valid).toBe(true);

    // Simulate database tampering on entry 0
    const tampered = audit.allChronological().map((e) => ({ ...e }));
    tampered[0]!.action = 'auth.forged';
    const check = audit.verifyChain(tampered);
    expect(check.valid).toBe(false);
    expect(check.brokenAtIndex).toBe(0);
  });
});
