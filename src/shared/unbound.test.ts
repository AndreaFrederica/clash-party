import { describe, expect, it } from 'vitest'
import {
  buildUnboundConfig,
  collectDohUpstreams,
  normalizeUnboundConfig,
  unboundQuote
} from './unbound'

describe('Unbound config generation', () => {
  it('generates native DoH forward zones and local-data', () => {
    const text = buildUnboundConfig({
      port: 15353,
      path: '/dns-query',
      endpoints: [
        { ip: '223.5.5.5', authName: 'dns.alidns.com', path: '/dns-query' },
        { ip: '223.6.6.6', authName: 'dns.alidns.com', path: '/dns-query' }
      ],
      bootstrapNameservers: [],
      localData: [
        { domain: 'node.example.com', value: '203.0.113.8' },
        { domain: 'ignored.example.com', value: 'not-an-ip' }
      ],
      caBundle: 'C:/Party/ca.crt',
      connectTimeoutMs: 5000,
      idleTimeoutMs: 30000
    })
    expect(text).toContain('interface: 127.0.0.1\n  port: 15353')
    expect(text).toContain('forward-https-upstream: yes')
    expect(text).toContain('forward-https-path: "/dns-query"')
    expect(text).toContain('forward-addr: 223.5.5.5#dns.alidns.com')
    expect(text).toContain('forward-addr: 223.6.6.6#dns.alidns.com')
    expect(text).toContain('local-data: "node.example.com. 60 IN A 203.0.113.8"')
    expect(text).not.toContain('ignored.example.com')
  })

  it('normalizes invalid settings and quotes unsafe values', () => {
    expect(normalizeUnboundConfig({ port: 80, enabled: true })).toMatchObject({
      port: 15353,
      enabled: true,
      forwardHttpsPath: '/dns-query'
    })
    expect(unboundQuote('C:\\a"b\n')).toBe('"C:\\\\a\\"b"')
  })

  it('takes DoH servers from Clash DNS config before the fallback UI list', () => {
    const urls = collectDohUpstreams({
      nameserver: ['https://223.5.5.5/dns-query', 'udp://8.8.8.8'],
      'proxy-server-nameserver': ['https://doh.pub/dns-query']
    })
    expect(urls).toEqual(['https://dns.alidns.com/dns-query', 'https://doh.pub/dns-query'])
  })
})
