import {
  Badge,
  Button,
  Card,
  Chip,
  Divider,
  Input,
  Select,
  SelectItem,
  Tab,
  Tabs
} from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { getUnboundQueryLog, getUnboundStats } from '@renderer/utils/ipc'
import { parseUnboundDnsRecords, type DnsRecord } from '@renderer/utils/dns-log'
import { IoMdPause, IoMdPlay } from 'react-icons/io'
import { TbRefresh, TbWorldWww } from 'react-icons/tb'
import dayjs from '@renderer/utils/dayjs'

type RcodeTab = 'all' | 'ok' | 'other'
const QTYPES = ['ALL', 'A', 'AAAA', 'CNAME', 'HTTPS', 'SVCB', 'TXT', 'MX', 'NS', 'SOA', 'PTR']

const DnsRecords: React.FC = () => {
  const [records, setRecords] = useState<DnsRecord[]>([])
  const [stats, setStats] = useState<Record<string, string>>({})
  const [filter, setFilter] = useState('')
  const [tab, setTab] = useState<RcodeTab>('all')
  const [qtype, setQtype] = useState('ALL')
  const [paused, setPaused] = useState(false)
  const [rate, setRate] = useState(0)
  const previousSampleRef = useRef<{ queries: number; time: number } | null>(null)

  const load = useCallback(async (): Promise<void> => {
    try {
      const [lines, nextStats] = await Promise.all([getUnboundQueryLog(1000), getUnboundStats()])
      const parsed = parseUnboundDnsRecords(lines).reverse()
      setRecords(parsed)
      setStats(nextStats)
      const queries = Number(nextStats['total.num.queries'] ?? 0)
      const previous = previousSampleRef.current
      const now = Date.now()
      if (previous && queries >= previous.queries) {
        const elapsed = Math.max(0.1, (now - previous.time) / 1000)
        setRate((queries - previous.queries) / elapsed)
      } else {
        setRate(0)
      }
      previousSampleRef.current = { queries, time: now }
    } catch {
      // Keep the previous snapshot while Unbound is restarting.
    }
  }, [])

  useEffect(() => {
    if (paused) return
    void load()
    const timer = window.setInterval(() => void load(), 1500)
    return (): void => window.clearInterval(timer)
  }, [paused, load])

  const counts = useMemo(
    () => ({
      all: records.length,
      ok: records.filter((record) => record.rcode === 'NOERROR').length,
      other: records.filter((record) => record.rcode !== 'NOERROR').length
    }),
    [records]
  )

  const filteredRecords = useMemo(() => {
    const needle = filter.trim().toLowerCase()
    return records.filter((record) => {
      if (tab === 'ok' && record.rcode !== 'NOERROR') return false
      if (tab === 'other' && record.rcode === 'NOERROR') return false
      if (qtype !== 'ALL' && record.qtype !== qtype) return false
      if (!needle) return true
      return `${record.domain} ${record.client} ${record.qtype} ${record.rcode}`
        .toLowerCase()
        .includes(needle)
    })
  }, [records, filter, tab, qtype])

  const totalQueries = Number(stats['total.num.queries'] ?? 0)
  const cacheHits = Number(stats['total.num.cachehits'] ?? 0)
  const cacheHitRate = totalQueries > 0 ? ((cacheHits / totalQueries) * 100).toFixed(1) : '0.0'

  return (
    <BasePage
      title="DNS 记录"
      header={
        <div className="flex items-center gap-1">
          <Chip size="sm" variant="flat" color="primary">
            缓存命中率 {cacheHitRate}%
          </Chip>
          <Chip size="sm" variant="flat">
            {rate.toFixed(1)} 次/秒
          </Chip>
          <Button
            className="app-nodrag"
            title={paused ? '继续刷新' : '暂停刷新'}
            isIconOnly
            size="sm"
            variant="light"
            onPress={() => setPaused((value) => !value)}
          >
            {paused ? <IoMdPlay className="text-lg" /> : <IoMdPause className="text-lg" />}
          </Button>
          <Button
            className="app-nodrag"
            title="刷新"
            isIconOnly
            size="sm"
            variant="light"
            onPress={() => void load()}
          >
            <TbRefresh className="text-lg" />
          </Button>
        </div>
      }
    >
      <div className="overflow-x-auto sticky top-0 z-40 bg-background">
        <div className="flex items-center gap-2 p-2">
          <Tabs
            size="sm"
            color={tab === 'other' ? 'danger' : 'primary'}
            selectedKey={tab}
            variant="underlined"
            className="h-8 w-fit"
            onSelectionChange={(key) => setTab(key as RcodeTab)}
          >
            <Tab
              key="all"
              title={
                <Badge color="primary" size="sm" shape="circle" variant="flat" content={counts.all}>
                  <span className="p-1">全部</span>
                </Badge>
              }
            />
            <Tab
              key="ok"
              title={
                <Badge color="success" size="sm" shape="circle" variant="flat" content={counts.ok}>
                  <span className="p-1">成功</span>
                </Badge>
              }
            />
            <Tab
              key="other"
              title={
                <Badge
                  color="danger"
                  size="sm"
                  shape="circle"
                  variant="flat"
                  content={counts.other}
                >
                  <span className="p-1">异常</span>
                </Badge>
              }
            />
          </Tabs>
          <Input
            variant="flat"
            size="sm"
            value={filter}
            placeholder="筛选域名、客户端、类型或响应码"
            isClearable
            onValueChange={setFilter}
          />
          <Select
            classNames={{ trigger: 'data-[hover=true]:bg-default-200' }}
            size="sm"
            className="w-36 min-w-28"
            aria-label="DNS 记录类型"
            selectedKeys={[qtype]}
            disallowEmptySelection
            onSelectionChange={(keys) => setQtype(String(keys.currentKey ?? 'ALL'))}
          >
            {QTYPES.map((type) => (
              <SelectItem key={type}>{type === 'ALL' ? '全部类型' : type}</SelectItem>
            ))}
          </Select>
        </div>
        <Divider />
      </div>
      {paused && (
        <div className="px-4 pt-2 text-xs text-warning">已暂停刷新，显示暂停前的记录。</div>
      )}
      {filteredRecords.length === 0 ? (
        <div className="p-8 text-center text-sm opacity-60">
          {records.length === 0 ? '暂无 DNS 解析记录' : '没有匹配的 DNS 记录'}
        </div>
      ) : (
        <div>
          {filteredRecords.map((record, index) => (
            <div
              key={`${record.timestamp ?? 0}-${index}-${record.domain}-${record.qtype}`}
              className="px-2 pb-2 first:pt-2"
            >
              <Card className="w-full">
                <div className="flex w-full items-center">
                  <div className="ml-3 flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-default-100">
                    <TbWorldWww className="text-[28px]" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2 px-3 pt-3">
                      <span
                        className="min-w-0 flex-1 truncate text-left font-medium"
                        title={record.domain}
                      >
                        {record.domain}
                      </span>
                      <small className="shrink-0 text-foreground-500">
                        {record.timestamp ? dayjs(record.timestamp * 1000).format('HH:mm:ss') : ''}
                      </small>
                    </div>
                    <div className="flex gap-1 overflow-x-auto no-scrollbar px-3 pb-3 pt-2">
                      <Chip
                        color={record.rcode === 'NOERROR' ? 'success' : 'danger'}
                        size="sm"
                        radius="sm"
                        variant="dot"
                      >
                        {record.rcode}
                      </Chip>
                      <Chip size="sm" radius="sm" variant="bordered">
                        {record.qtype}
                      </Chip>
                      <Chip size="sm" radius="sm" variant="bordered">
                        {record.latencyMs !== null ? `${record.latencyMs.toFixed(1)} ms` : '—'}
                      </Chip>
                      <Chip size="sm" radius="sm" variant="bordered">
                        客户端 {record.client}
                      </Chip>
                      <Chip color="primary" size="sm" radius="sm" variant="bordered">
                        Unbound DNS
                      </Chip>
                    </div>
                  </div>
                </div>
              </Card>
            </div>
          ))}
        </div>
      )}
    </BasePage>
  )
}

export default DnsRecords
