import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import type { NetworkPolicy } from '@nebulaloom/protocol';

export interface EgressCheckResult {
  allowed: boolean;
  reason: string;
  normalizedHost?: string;
}

function ipv4ToInt(ip: string): number | null {
  const parts = ip.split('.').map(Number);
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) {
    return null;
  }
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0;
}

function inCidr4(ip: string, base: string, maskBits: number): boolean {
  const ipInt = ipv4ToInt(ip);
  const baseInt = ipv4ToInt(base);
  if (ipInt === null || baseInt === null) return false;
  const mask = maskBits === 0 ? 0 : (~0 << (32 - maskBits)) >>> 0;
  return (ipInt & mask) === (baseInt & mask);
}

/** Detects loopback, RFC1918 private networks, link-local / cloud metadata, CGNAT, and IPv6 local ranges */
export function isPrivateOrReservedIp(ipRaw: string): boolean {
  let ip = ipRaw.trim().toLowerCase();
  if (ip.startsWith('[') && ip.endsWith(']')) {
    ip = ip.slice(1, -1);
  }
  // Unwrap IPv4-mapped IPv6 addresses like ::ffff:127.0.0.1
  if (ip.startsWith('::ffff:')) {
    const mapped = ip.slice(7);
    if (isIP(mapped) === 4) {
      return isPrivateOrReservedIp(mapped);
    }
  }
  const version = isIP(ip);
  if (version === 4) {
    return (
      inCidr4(ip, '0.0.0.0', 8) || // "this network"
      inCidr4(ip, '10.0.0.0', 8) || // RFC1918
      inCidr4(ip, '100.64.0.0', 10) || // CGNAT
      inCidr4(ip, '127.0.0.0', 8) || // Loopback
      inCidr4(ip, '169.254.0.0', 16) || // Link-local & AWS/GCP/Aliyun metadata 169.254.169.254
      inCidr4(ip, '172.16.0.0', 12) || // RFC1918
      inCidr4(ip, '192.168.0.0', 16) || // RFC1918
      inCidr4(ip, '224.0.0.0', 4) || // Multicast
      inCidr4(ip, '240.0.0.0', 4) // Reserved
    );
  }
  if (version === 6) {
    return (
      ip === '::' ||
      ip === '::1' ||
      ip.startsWith('fc') ||
      ip.startsWith('fd') || // Unique local fc00::/7
      ip.startsWith('fe8') ||
      ip.startsWith('fe9') ||
      ip.startsWith('fea') ||
      ip.startsWith('feb') || // Link-local fe80::/10
      ip.startsWith('ff') // Multicast
    );
  }
  return false;
}

function hostMatchesAllowlist(hostname: string, allowedHosts: string[]): boolean {
  const host = hostname.toLowerCase();
  return allowedHosts.some((patternRaw) => {
    const pattern = patternRaw.trim().toLowerCase();
    if (!pattern) return false;
    if (pattern === host) return true;
    if (pattern.startsWith('*.')) {
      const suffix = pattern.slice(1); // ".example.com"
      return host.endsWith(suffix) && host.length > suffix.length;
    }
    return false;
  });
}

/**
 * SSRF & Egress Firewall for plugins.
 * Blocks private/loopback/cloud-metadata hosts and enforces per-plugin host allowlists.
 */
export class EgressGuard {
  checkUrl(rawUrl: string, policy: NetworkPolicy): EgressCheckResult {
    let parsed: URL;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return { allowed: false, reason: `Invalid URL: ${rawUrl}` };
    }

    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return {
        allowed: false,
        reason: `Blocked protocol "${parsed.protocol}" (only http/https permitted)`,
      };
    }

    const rawHostname = parsed.hostname.toLowerCase();
    const hostname =
      rawHostname.startsWith('[') && rawHostname.endsWith(']')
        ? rawHostname.slice(1, -1)
        : rawHostname;

    const isLocalName =
      hostname === 'localhost' ||
      hostname.endsWith('.localhost') ||
      hostname.endsWith('.local') ||
      hostname.endsWith('.internal') ||
      hostname === 'metadata.google.internal';

    if (!policy.allowPrivateNetwork && (isLocalName || isPrivateOrReservedIp(hostname))) {
      return {
        allowed: false,
        reason: `SSRF blocked: access to private/loopback/metadata host "${hostname}" is denied`,
        normalizedHost: hostname,
      };
    }

    if (!hostMatchesAllowlist(hostname, policy.allowedHosts)) {
      return {
        allowed: false,
        reason: `Outbound host "${hostname}" is not declared and approved in plugin network policy`,
        normalizedHost: hostname,
      };
    }

    return { allowed: true, reason: 'Allowed by egress policy', normalizedHost: hostname };
  }

  /** Performs static URL check + DNS resolution anti-rebinding check, then issues fetch */
  async safeFetch(
    rawUrl: string,
    policy: NetworkPolicy,
    init?: RequestInit
  ): Promise<Response> {
    const check = this.checkUrl(rawUrl, policy);
    if (!check.allowed) {
      const err = new Error(check.reason);
      err.name = 'EgressBlockedError';
      throw err;
    }

    const host = check.normalizedHost!;
    if (!policy.allowPrivateNetwork && isIP(host) === 0) {
      const resolved = await lookup(host, { all: true });
      for (const addr of resolved) {
        if (isPrivateOrReservedIp(addr.address)) {
          const err = new Error(
            `DNS rebinding / SSRF blocked: "${host}" resolved to private IP ${addr.address}`
          );
          err.name = 'EgressBlockedError';
          throw err;
        }
      }
    }

    return fetch(rawUrl, {
      ...init,
      redirect: 'error', // Prevent open-redirect SSRF bypass to internal IPs
    });
  }
}
