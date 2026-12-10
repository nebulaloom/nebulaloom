import type { PluginManifest, SecurityScanFinding, SecurityScanReport } from '@nebulaloom/protocol';

interface DangerousPatternRule {
  ruleId: string;
  severity: 'warning' | 'critical';
  regex: RegExp;
  message: string;
}

const DANGEROUS_PATTERNS: DangerousPatternRule[] = [
  {
    ruleId: 'SEC-001',
    severity: 'critical',
    regex: /\b(child_process|execSync|spawnSync|execFile)\b/,
    message: 'Direct OS command execution (child_process) is forbidden in sandboxed plugins',
  },
  {
    ruleId: 'SEC-002',
    severity: 'critical',
    regex: /\b(eval\s*\(|new\s+Function\s*\()/,
    message: 'Dynamic code evaluation (eval / new Function) is forbidden',
  },
  {
    ruleId: 'SEC-003',
    severity: 'critical',
    regex: /\bprocess\.env\b/,
    message: 'Direct process.env access is forbidden; use ctx.secrets vault handle instead',
  },
  {
    ruleId: 'SEC-004',
    severity: 'critical',
    regex: /\b(node:fs|from\s+['"]fs['"]|require\(['"]fs['"]\))/,
    message: 'Direct host filesystem access is forbidden; use core.storage capability instead',
  },
  {
    ruleId: 'SEC-005',
    severity: 'critical',
    regex: /\b(node:net|node:dgram|node:tls)\b/,
    message: 'Raw socket access bypasses EgressGuard SSRF firewall and is forbidden',
  },
  {
    ruleId: 'SEC-006',
    severity: 'warning',
    regex: /\bfetch\s*\(/,
    message: 'Direct global fetch() detected; prefer ctx.network.fetch() to honor EgressGuard policy',
  },
  {
    ruleId: 'SEC-007',
    severity: 'warning',
    regex: /__proto__|constructor\.prototype/,
    message: 'Potential prototype pollution pattern detected',
  },
];

/**
 * Static security scanner used by Plugin Studio & NebulaLoom Hub before
 * approving AI-generated or third-party plugins.
 */
export function scanPluginSource(
  manifest: PluginManifest,
  sourceCode: string
): SecurityScanReport {
  const findings: SecurityScanFinding[] = [];

  for (const rule of DANGEROUS_PATTERNS) {
    const match = sourceCode.match(rule.regex);
    if (match) {
      findings.push({
        severity: rule.severity,
        ruleId: rule.ruleId,
        message: rule.message,
        snippet: match[0],
      });
    }
  }

  // Manifest-level security hygiene checks
  if (manifest.network.allowPrivateNetwork) {
    findings.push({
      severity: 'warning',
      ruleId: 'MAN-001',
      message: 'Manifest requests allowPrivateNetwork=true; requires elevated admin security review',
    });
  }

  if (manifest.permissions.request.includes('*')) {
    findings.push({
      severity: 'critical',
      ruleId: 'MAN-002',
      message: 'Wildcard "*" permission request violates Least Privilege policy',
    });
  }

  for (const tool of manifest.ai.tools) {
    if (tool.riskLevel === 'critical' && !tool.requiredPermission) {
      findings.push({
        severity: 'warning',
        ruleId: 'AI-001',
        message: `Critical AI tool "${tool.name}" should declare a requiredPermission for User ∩ Plugin enforcement`,
      });
    }
  }

  const criticalCount = findings.filter((f) => f.severity === 'critical').length;
  const warningCount = findings.filter((f) => f.severity === 'warning').length;
  const score = Math.max(0, 100 - criticalCount * 35 - warningCount * 10);

  return {
    passed: criticalCount === 0,
    score,
    findings,
  };
}
