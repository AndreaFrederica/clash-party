export interface DnsRecord {
  timestamp: number | null
  client: string
  domain: string
  qtype: string
  rcode: string
  latencyMs: number | null
}

/**
 * Parse Unbound's log-replies lines, for example:
 * [1798146164] ... info: 127.0.0.1 example.com. A IN NOERROR 0.012345 1 70
 */
export function parseUnboundDnsRecords(lines: string[]): DnsRecord[] {
  const records: DnsRecord[] = []
  for (const line of lines) {
    const match = line.match(
      / info: (\S+) (\S+) (A|AAAA|CNAME|HTTPS|SVCB|TXT|MX|NS|SOA|PTR|ANY) IN (\S+)(?: ([0-9.]+))?/
    )
    if (!match) continue
    const timestampMatch = line.match(/^\[(\d+)\]/)
    records.push({
      timestamp: timestampMatch ? Number(timestampMatch[1]) : null,
      client: match[1],
      domain: match[2].replace(/\.$/, ''),
      qtype: match[3],
      rcode: match[4],
      latencyMs: match[5] ? Number(match[5]) * 1000 : null
    })
  }
  return records
}
