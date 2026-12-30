import { describe, expect, it } from 'vitest'
import {
  buildUnboundConfig,
  collectDohUpstreams,
  normalizeUnboundConfig,
  unboundQuote
} from './unbound'

describe('Unbound config generation', () => {
  it('uses a private Linux control socket instead of a TCP control port', () => {
    const text = buildUnboundConfig({
      port: 15353,
      controlPort: 15454,
      controlSocket: '/home/test/control.sock',
      path: '/dns-query',
      endpoints: [],
      bootstrapNameservers: [],
      localData: [],
      caBundle: '/etc/ssl/cert.pem',
      connectTimeoutMs: 5000,
      idleTimeoutMs: 30000
    })
    expect(text).toContain('control-interface: "/home/test/control.sock"')
    expect(text).not.toContain('control-port:')
  })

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

  it('emits cache tuning, domain-specific upstreams and user native config', () => {
    const text = buildUnboundConfig({
      port: 15353,
      path: '/dns-query',
      endpoints: [{ ip: '223.5.5.5', authName: 'dns.alidns.com', path: '/dns-query' }],
      bootstrapNameservers: [],
      localData: [],
      caBundle: 'C:/Party/ca.crt',
      connectTimeoutMs: 5000,
      idleTimeoutMs: 30000,
      fakeIPUpstream: '127.0.0.1@7874',
      realDomains: ['time.apple.com', 'office.example.com'],
      cacheMinTtl: 10,
      cacheMaxTtl: 3600,
      cacheNegativeTtl: 300,
      msgCacheSizeMb: 128,
      rrsetCacheSizeMb: 256,
      prefetch: true,
      verbosity: 2,
      customRules: [
        { domain: 'office.example.com', mode: 'udp', forwardAddrs: ['10.0.0.53@5353'] },
        {
          domain: 'google.com',
          mode: 'https',
          path: '/dns-query',
          forwardAddrs: ['8.8.8.8#dns.google']
        },
        {
          domain: 'cloudflare.com',
          mode: 'tls',
          forwardAddrs: ['1.1.1.1@853#cloudflare-dns.com']
        }
      ],
      nativeConfig:
        'server:\n  local-zone: "intranet.lan." static\n  local-data: "printer.intranet.lan. 60 IN A 192.168.1.20"'
    })
    expect(text).toContain('cache-min-ttl: 10')
    expect(text).toContain('cache-max-ttl: 3600')
    expect(text).toContain('cache-max-negative-ttl: 300')
    expect(text).toContain('msg-cache-size: 128m')
    expect(text).toContain('rrset-cache-size: 256m')
    expect(text).toContain('prefetch: yes')
    expect(text).toContain('verbosity: 2')
    expect(text.match(/name: "office\.example\.com\."/g)).toHaveLength(1)
    expect(text).toContain('forward-addr: 10.0.0.53@5353')
    expect(text).toContain('name: "google.com."\n  forward-https-upstream: yes')
    expect(text).toContain('forward-addr: 8.8.8.8#dns.google')
    expect(text).toContain('name: "cloudflare.com."\n  forward-tls-upstream: yes')
    expect(text).toContain('forward-addr: 1.1.1.1@853#cloudflare-dns.com')
    expect(text).toContain('local-zone: "intranet.lan." static')
  })
})
