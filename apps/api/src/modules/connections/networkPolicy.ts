import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { NetworkPolicyError } from '../../utils/errors.js';

export interface NetworkPolicyConfig {
  allowPrivateTargets: boolean;
  allowedTargetHosts: readonly string[];
  allowedTargetPorts: readonly number[];
}

export interface ValidatedDestination {
  originalHost: string;
  connectAddress: string;
  port: number;
  family: 4 | 6;
}

export type DnsLookupFn = (
  hostname: string,
) => Promise<Array<{ address: string; family: number }>>;

const defaultDnsLookup: DnsLookupFn = (hostname) => lookup(hostname, { all: true, verbatim: true });

function ipv4ToInt(ip: string): number {
  const parts = ip.split('.').map(Number);
  return (((parts[0]! << 24) >>> 0) + (parts[1]! << 16) + (parts[2]! << 8) + parts[3]!) >>> 0;
}

function inCidr4(ipInt: number, baseIp: string, prefixLen: number): boolean {
  const mask = prefixLen === 0 ? 0 : (~0 << (32 - prefixLen)) >>> 0;
  return (ipInt & mask) === (ipv4ToInt(baseIp) & mask);
}

function isCloudMetadataIpv4(ip: string): boolean {
  const ipInt = ipv4ToInt(ip);
  // 169.254.0.0/16 (link-local & cloud metadata 169.254.169.254)
  return inCidr4(ipInt, '169.254.0.0', 16);
}

function isBlockedPrivateIpv4(ip: string): boolean {
  const ipInt = ipv4ToInt(ip);
  return (
    inCidr4(ipInt, '0.0.0.0', 8) || // Unspecified / "this network"
    inCidr4(ipInt, '10.0.0.0', 8) || // RFC1918
    inCidr4(ipInt, '100.64.0.0', 10) || // CGNAT RFC6598
    inCidr4(ipInt, '127.0.0.0', 8) || // Loopback
    inCidr4(ipInt, '169.254.0.0', 16) || // Link-local / Metadata
    inCidr4(ipInt, '172.16.0.0', 12) || // RFC1918
    inCidr4(ipInt, '192.0.0.0', 24) || // IETF Protocol Assignments
    inCidr4(ipInt, '192.0.2.0', 24) || // TEST-NET-1
    inCidr4(ipInt, '192.168.0.0', 16) || // RFC1918
    inCidr4(ipInt, '198.18.0.0', 15) || // Benchmarking
    inCidr4(ipInt, '198.51.100.0', 24) || // TEST-NET-2
    inCidr4(ipInt, '203.0.113.0', 24) || // TEST-NET-3
    inCidr4(ipInt, '224.0.0.0', 4) || // Multicast
    inCidr4(ipInt, '240.0.0.0', 4) // Reserved
  );
}

function extractMappedIpv4(ip: string): string | null {
  const lower = ip.toLowerCase();
  if (!lower.startsWith('::ffff:')) return null;
  const tail = lower.slice(7);
  if (isIP(tail) === 4) return tail;
  const hexGroups = tail.split(':');
  if (hexGroups.length === 2) {
    const hi = parseInt(hexGroups[0]!, 16);
    const lo = parseInt(hexGroups[1]!, 16);
    if (!Number.isNaN(hi) && !Number.isNaN(lo)) {
      return `${(hi >> 8) & 0xff}.${hi & 0xff}.${(lo >> 8) & 0xff}.${lo & 0xff}`;
    }
  }
  return null;
}

function isLinkLocalIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  return lower.startsWith('fe80:') || lower.startsWith('fe9') || lower.startsWith('fea') || lower.startsWith('feb');
}

function isBlockedPrivateIpv6(ip: string): boolean {
  const lower = ip.toLowerCase();
  const mapped4 = extractMappedIpv4(lower);
  if (mapped4) {
    return isBlockedPrivateIpv4(mapped4);
  }
  if (lower === '::' || lower === '::1' || lower === '0:0:0:0:0:0:0:1' || lower === '0:0:0:0:0:0:0:0') {
    return true;
  }
  if (isLinkLocalIpv6(lower)) return true; // fe80::/10
  if (lower.startsWith('fc') || lower.startsWith('fd')) return true; // fc00::/7 ULA
  if (lower.startsWith('ff')) return true; // ff00::/8 Multicast
  return false;
}

export function isIpAllowedByPolicy(
  ip: string,
  options: { allowPrivateTargets: boolean; explicitlyAllowlistedHost: boolean },
): boolean {
  const family = isIP(ip);
  if (family === 4) {
    if (!options.explicitlyAllowlistedHost && isCloudMetadataIpv4(ip)) {
      return false;
    }
    if (!options.allowPrivateTargets && !options.explicitlyAllowlistedHost && isBlockedPrivateIpv4(ip)) {
      return false;
    }
    return true;
  }
  if (family === 6) {
    const mapped4 = extractMappedIpv4(ip);
    if (mapped4) {
      return isIpAllowedByPolicy(mapped4, options);
    }
    if (!options.explicitlyAllowlistedHost && isLinkLocalIpv6(ip)) {
      return false;
    }
    if (!options.allowPrivateTargets && !options.explicitlyAllowlistedHost && isBlockedPrivateIpv6(ip)) {
      return false;
    }
    return true;
  }
  return false;
}

export async function validateTargetDestination(
  host: string,
  port: number,
  policy: NetworkPolicyConfig,
  dnsLookup: DnsLookupFn = defaultDnsLookup,
): Promise<ValidatedDestination> {
  const normalizedHost = host.trim().toLowerCase();
  if (!normalizedHost || /[\s@/?#\\]/.test(normalizedHost)) {
    throw new NetworkPolicyError('Target host format is invalid.');
  }

  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new NetworkPolicyError('Target port must be between 1 and 65535.');
  }

  if (policy.allowedTargetPorts.length > 0 && !policy.allowedTargetPorts.includes(port)) {
    throw new NetworkPolicyError('Target port is not permitted by deployment policy.');
  }

  const normalizedAllowlist = policy.allowedTargetHosts.map((h) => h.trim().toLowerCase());
  const explicitlyAllowlistedHost = normalizedAllowlist.includes(normalizedHost);
  if (normalizedAllowlist.length > 0 && !explicitlyAllowlistedHost) {
    throw new NetworkPolicyError('Target host is not in the configured host allowlist.');
  }

  const directFamily = isIP(normalizedHost);
  if (directFamily === 4 || directFamily === 6) {
    if (
      !isIpAllowedByPolicy(normalizedHost, {
        allowPrivateTargets: policy.allowPrivateTargets,
        explicitlyAllowlistedHost,
      })
    ) {
      throw new NetworkPolicyError('Target IP address is blocked by network policy.');
    }
    return {
      originalHost: host.trim(),
      connectAddress: normalizedHost,
      port,
      family: directFamily,
    };
  }

  let addresses: Array<{ address: string; family: number }>;
  try {
    addresses = await dnsLookup(normalizedHost);
  } catch {
    throw new NetworkPolicyError('Unable to resolve target database hostname.');
  }

  if (addresses.length === 0) {
    throw new NetworkPolicyError('Unable to resolve target database hostname.');
  }

  for (const entry of addresses) {
    if (
      !isIpAllowedByPolicy(entry.address, {
        allowPrivateTargets: policy.allowPrivateTargets,
        explicitlyAllowlistedHost,
      })
    ) {
      throw new NetworkPolicyError('Target host resolves to a restricted network address.');
    }
  }

  const primary = addresses[0]!;
  return {
    originalHost: host.trim(),
    connectAddress: primary.address,
    port,
    family: primary.family === 6 ? 6 : 4,
  };
}
