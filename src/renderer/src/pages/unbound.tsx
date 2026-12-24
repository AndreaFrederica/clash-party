import { Button, Chip, Divider, Input, Switch } from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import React, { useCallback, useEffect, useState } from 'react'
import {
  getUnboundConfig,
  getUnboundGeneratedConfig,
  getUnboundQueryLog,
  getUnboundStats,
  getUnboundStatus,
  getMihomoMonitorStats,
  patchUnboundConfig,
  restartUnbound,
  startUnbound,
  stopUnbound
} from '@renderer/utils/ipc'
import type { IUnboundConfig, IUnboundStatus } from '../../../shared/unbound'

const formatBytes = (bytes: number): string => {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const index = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1)
  return `${(bytes / 1024 ** index).toFixed(index === 0 ? 0 : 2)} ${units[index]}`
}

const Unbound: React.FC = () => {
  const [config, setConfig] = useState<IUnboundConfig | null>(null)
  const [status, setStatus] = useState<IUnboundStatus | null>(null)
  const [generated, setGenerated] = useState('')
  const [stats, setStats] = useState<Record<string, string>>({})
  const [queryLog, setQueryLog] = useState<string[]>([])
  const [monitor, setMonitor] = useState<Awaited<ReturnType<typeof getMihomoMonitorStats>> | null>(
    null
  )
  const [search, setSearch] = useState('')
  const [history, setHistory] = useState<
    Array<{ t: number; queries: number; hits: number; rec: number }>
  >([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const refresh = useCallback(async (): Promise<void> => {
    const [nextConfig, nextStatus, nextGenerated, nextStats, nextQueryLog, nextMonitor] =
      await Promise.all([
        getUnboundConfig(),
        getUnboundStatus(),
        getUnboundGeneratedConfig(),
        getUnboundStats(),
        getUnboundQueryLog(200),
        getMihomoMonitorStats()
      ])
    setConfig(nextConfig)
    setStatus(nextStatus)
    setGenerated(nextGenerated)
    setStats(nextStats)
    setQueryLog(nextQueryLog)
    setMonitor(nextMonitor)
    setHistory((previous) => [
      ...previous.slice(-59),
      {
        t: Date.now(),
        queries: Number(nextStats['total.num.queries'] ?? 0),
        hits: Number(nextStats['total.num.cachehits'] ?? 0),
        rec: Number(nextStats['total.num.recursivereplies'] ?? 0)
      }
    ])
  }, [])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => {
      void Promise.all([
        getUnboundStatus(),
        getUnboundStats(),
        getUnboundQueryLog(200),
        getMihomoMonitorStats()
      ]).then(([nextStatus, nextStats, nextQueryLog, nextMonitor]) => {
        setStatus(nextStatus)
        setStats(nextStats)
        setQueryLog(nextQueryLog)
        setMonitor(nextMonitor)
        setHistory((previous) => [
          ...previous.slice(-59),
          {
            t: Date.now(),
            queries: Number(nextStats['total.num.queries'] ?? 0),
            hits: Number(nextStats['total.num.cachehits'] ?? 0),
            rec: Number(nextStats['total.num.recursivereplies'] ?? 0)
          }
        ])
      })
    }, 2000)
    return () => window.clearInterval(timer)
  }, [refresh])

  const run = async (label: string, action: () => Promise<unknown>): Promise<void> => {
    if (busy) return
    setBusy(true)
    setMessage('')
    try {
      await action()
      await refresh()
      setMessage(`${label}成功`)
    } catch (error) {
      setMessage(`${label}失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  if (!config) {
    return (
      <BasePage title="Unbound DNS">
        <div className="p-4 text-sm opacity-70">正在读取 Unbound 配置…</div>
      </BasePage>
    )
  }
  const totalQueries = Number(stats['total.num.queries'] ?? 0)
  const cacheHits = Number(stats['total.num.cachehits'] ?? 0)
  const recursiveReplies = Number(stats['total.num.recursivereplies'] ?? 0)
  const cacheHitRate = totalQueries > 0 ? ((cacheHits / totalQueries) * 100).toFixed(1) : '0.0'
  const visibleLogs = search.trim()
    ? queryLog.filter((line) => line.toLowerCase().includes(search.trim().toLowerCase()))
    : queryLog
  const topDomains = Object.entries(
    queryLog.reduce<Record<string, number>>((acc, line) => {
      const match = line.match(
        /(?:query:|info: \S+) ([^\s]+?)\.? (?:A|AAAA|CNAME|HTTPS|TXT|MX|NS|PTR) IN/
      )
      if (match) acc[match[1]] = (acc[match[1]] ?? 0) + 1
      return acc
    }, {})
  )
    .sort((a, b) => b[1] - a[1])
    .slice(0, 10)
  const maxQueries = Math.max(1, ...history.map((item) => item.queries))
  const chartPoint = (value: number, index: number): string => {
    const x = history.length <= 1 ? 150 : (index / (history.length - 1)) * 300
    return `${x.toFixed(1)},${(76 - (value / maxQueries) * 68).toFixed(1)}`
  }

  const save = (): Promise<void> =>
    run('保存并重新加载核心', async () => {
      await patchUnboundConfig({
        ...config,
        port: Number(config.port),
        connectTimeoutMs: Number(config.connectTimeoutMs),
        idleTimeoutMs: Number(config.idleTimeoutMs),
        upstreams: config.upstreams
          .map((item) => item.trim())
          .filter((item) => item.startsWith('https://'))
      })
    })

  return (
    <BasePage title="Unbound DNS">
      <SettingCard title="Windows 原生 DoH 解析进程">
        <SettingItem title="启用 Unbound 集成" divider>
          <Switch
            size="sm"
            isSelected={config.enabled}
            onValueChange={(enabled) => setConfig({ ...config, enabled })}
          />
        </SettingItem>
        <SettingItem title="接管 Mihomo 真实 DNS（保留 Fake-IP 入站）" divider>
          <Switch
            size="sm"
            isSelected={config.applyToMihomo}
            onValueChange={(applyToMihomo) => setConfig({ ...config, applyToMihomo })}
          />
        </SettingItem>
        <SettingItem
          title="真实 IP 模式（关闭 Fake-IP，所有普通域名由 Unbound 通过 DoH 返回真实地址）"
          divider
        >
          <Switch
            size="sm"
            isSelected={config.dnsMode === 'real-ip'}
            onValueChange={(real) =>
              setConfig({ ...config, dnsMode: real ? 'real-ip' : 'fake-ip' })
            }
          />
        </SettingItem>
        <SettingItem title="监听端口（仅 127.0.0.1）" divider>
          <Input
            size="sm"
            className="w-32"
            type="number"
            value={String(config.port)}
            onValueChange={(value) => setConfig({ ...config, port: Number(value) || 15353 })}
          />
        </SettingItem>
        <SettingItem title="Unbound 本地控制端口（127.0.0.1，用于 stats 与日志接口）" divider>
          <Input
            size="sm"
            className="w-32"
            type="number"
            value={String(config.controlPort)}
            onValueChange={(value) => setConfig({ ...config, controlPort: Number(value) || 15454 })}
          />
        </SettingItem>
        <SettingItem title="DoH 路径" divider>
          <Input
            size="sm"
            className="w-56"
            value={config.forwardHttpsPath}
            onValueChange={(forwardHttpsPath) => setConfig({ ...config, forwardHttpsPath })}
          />
        </SettingItem>
        <SettingItem title="手动备用 DoH 上游（每行一个 URL；当前 Clash 配置里有 https:// 上游时优先从 Clash 生成）">
          <textarea
            className="min-h-24 w-full rounded-medium border border-default-200 bg-default-100 p-2 text-sm outline-none"
            value={config.upstreams.join('\n')}
            onChange={(event) =>
              setConfig({ ...config, upstreams: event.target.value.split(/\r?\n/) })
            }
          />
        </SettingItem>
        <Divider className="my-2" />
        <div className="flex flex-wrap gap-2">
          <Button color="primary" isLoading={busy} onPress={() => void save()}>
            保存并应用
          </Button>
          <Button
            variant="flat"
            isDisabled={busy}
            onPress={() => void run('启动 Unbound', startUnbound)}
          >
            启动
          </Button>
          <Button
            variant="flat"
            color="warning"
            isDisabled={busy}
            onPress={() => void run('停止 Unbound', stopUnbound)}
          >
            停止
          </Button>
          <Button
            variant="flat"
            isDisabled={busy}
            onPress={() => void run('重启 Unbound', restartUnbound)}
          >
            重启
          </Button>
        </div>
        {message && <div className="mt-2 text-sm text-default-600">{message}</div>}
      </SettingCard>

      <SettingCard title="运行状态">
        <SettingItem title="状态" divider>
          <Chip size="sm" color={status?.running ? 'success' : 'default'}>
            {status?.running ? `运行中 · PID ${status.pid}` : '未运行'}
          </Chip>
        </SettingItem>
        <SettingItem title="可执行文件" divider>
          <span className="text-sm break-all">{status?.binaryPath ?? '未找到'}</span>
        </SettingItem>
        <SettingItem title="配置档案" divider>
          <span className="text-sm break-all">{status?.configPath ?? '-'}</span>
        </SettingItem>
        {status?.lastError && (
          <SettingItem title="错误" divider>
            <span className="text-sm text-danger break-all">{status.lastError}</span>
          </SettingItem>
        )}
        {status?.logTail && (
          <pre className="max-h-48 overflow-auto whitespace-pre-wrap text-xs">{status.logTail}</pre>
        )}
      </SettingCard>

      <SettingCard title="DNS 统计接口（unbound-control stats_noreset）">
        {Object.keys(stats).length === 0 ? (
          <div className="text-sm opacity-70">
            暂无统计数据。请确认 Unbound 正在运行，且资源目录包含 unbound-control.exe。
          </div>
        ) : (
          <>
            <div className="mb-3 grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
              <div className="rounded bg-default-100 p-2">
                <div className="text-xs opacity-60">总查询数</div>
                <div className="font-mono text-lg">{totalQueries}</div>
              </div>
              <div className="rounded bg-default-100 p-2">
                <div className="text-xs opacity-60">缓存命中</div>
                <div className="font-mono text-lg">{cacheHits}</div>
              </div>
              <div className="rounded bg-default-100 p-2">
                <div className="text-xs opacity-60">缓存命中率</div>
                <div className="font-mono text-lg">{cacheHitRate}%</div>
              </div>
              <div className="rounded bg-default-100 p-2">
                <div className="text-xs opacity-60">递归回复</div>
                <div className="font-mono text-lg">{recursiveReplies}</div>
              </div>
            </div>
            <div className="mb-3">
              <div className="mb-1 text-xs opacity-60">查询量历史曲线（每 2 秒采样）</div>
              <svg viewBox="0 0 300 80" className="h-24 w-full rounded bg-default-100">
                <polyline
                  fill="none"
                  stroke="#3b82f6"
                  strokeWidth="1.5"
                  points={history.map((item, index) => chartPoint(item.queries, index)).join(' ')}
                />
                <polyline
                  fill="none"
                  stroke="#22c55e"
                  strokeWidth="1.5"
                  points={history.map((item, index) => chartPoint(item.hits, index)).join(' ')}
                />
              </svg>
            </div>
            <div className="grid max-h-72 grid-cols-1 gap-1 overflow-auto text-xs md:grid-cols-2">
              {Object.entries(stats).map(([key, value]) => (
                <div
                  key={key}
                  className="flex justify-between gap-3 rounded bg-default-100 px-2 py-1"
                >
                  <span className="opacity-70">{key}</span>
                  <span className="font-mono">{value}</span>
                </div>
              ))}
            </div>
          </>
        )}
      </SettingCard>

      <SettingCard title="Mihomo 流量与连接监控">
        {!monitor?.online ? (
          <div className="text-sm opacity-70">
            Mihomo 监控接口未响应（127.0.0.1:15455，仅本机回环）。
          </div>
        ) : (
          <>
            <div className="mb-3 grid grid-cols-2 gap-2 text-sm md:grid-cols-4">
              <div className="rounded bg-default-100 p-2">
                <div className="text-xs opacity-60">活动连接</div>
                <div className="font-mono text-lg">{monitor.connections}</div>
              </div>
              <div className="rounded bg-default-100 p-2">
                <div className="text-xs opacity-60">累计上传</div>
                <div className="font-mono text-lg">{formatBytes(monitor.uploadTotal)}</div>
              </div>
              <div className="rounded bg-default-100 p-2">
                <div className="text-xs opacity-60">累计下载</div>
                <div className="font-mono text-lg">{formatBytes(monitor.downloadTotal)}</div>
              </div>
              <div className="rounded bg-default-100 p-2">
                <div className="text-xs opacity-60">内存占用</div>
                <div className="font-mono text-lg">
                  {monitor.memoryInuse > 0 ? formatBytes(monitor.memoryInuse) : 'N/A'}
                </div>
              </div>
            </div>
            <div className="max-h-64 overflow-auto text-xs">
              {monitor.activeChains.map((conn, index) => (
                <div
                  key={`${conn.host}-${index}`}
                  className="flex justify-between gap-3 border-b border-default-100 py-1"
                >
                  <span className="truncate">{conn.host || '(IP connection)'}</span>
                  <span className="shrink-0 opacity-70">{conn.chains.join(' ← ')}</span>
                  <span className="shrink-0 font-mono">
                    ↑{formatBytes(conn.upload)} ↓{formatBytes(conn.download)}
                  </span>
                </div>
              ))}
            </div>
          </>
        )}
      </SettingCard>

      <SettingCard title={`实时 DNS 查询日志（最近 ${queryLog.length} 条）`}>
        <div className="mb-3 flex items-center gap-3">
          <Input
            size="sm"
            placeholder="搜索域名、IP、rcode、qtype…"
            value={search}
            onValueChange={setSearch}
          />
          <span className="shrink-0 text-xs opacity-70">
            {topDomains.length > 0
              ? `Top: ${topDomains
                  .slice(0, 3)
                  .map(([domain, count]) => `${domain}(${count})`)
                  .join(' · ')}`
              : `匹配 ${visibleLogs.length} 条`}
          </span>
        </div>
        {queryLog.length === 0 ? (
          <div className="text-sm opacity-70">暂无 query/reply 日志。</div>
        ) : visibleLogs.length === 0 ? (
          <div className="text-sm opacity-70">没有匹配的日志。</div>
        ) : (
          <pre className="max-h-80 overflow-auto whitespace-pre-wrap text-xs">
            {visibleLogs.join('\n')}
          </pre>
        )}
      </SettingCard>

      <SettingCard title="生成的 Unbound 配置">
        <pre className="max-h-96 overflow-auto whitespace-pre-wrap text-xs">
          {generated || '尚未生成。启用后保存并应用，Mihomo 重新生成配置时会同步生成。'}
        </pre>
      </SettingCard>
    </BasePage>
  )
}

export default Unbound
