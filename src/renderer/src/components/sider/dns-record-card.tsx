import { Button, Card, CardBody, CardFooter } from '@heroui/react'
import { TbBolt, TbDatabase, TbWorldWww } from 'react-icons/tb'
import { useLocation } from 'react-router-dom'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import React, { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Line } from 'react-chartjs-2'
import {
  Chart as ChartJS,
  CategoryScale,
  LinearScale,
  PointElement,
  LineElement,
  Filler,
  ChartOptions,
  ScriptableContext
} from 'chart.js'
import { getUnboundQueryLog, getUnboundStats } from '@renderer/utils/ipc'
import SiderItem from './sider-item'

ChartJS.register(CategoryScale, LinearScale, PointElement, LineElement, Filler)

interface Props {
  iconOnly?: boolean
  expanded?: boolean
}

interface DnsRecord {
  client: string
  domain: string
  qtype: string
  rcode: string
  latency: string
}

const parseDnsRecord = (line: string): DnsRecord | null => {
  // Unbound log-replies format:
  // info: 127.0.0.1 example.com. A IN NOERROR 0.012345 1 70
  const match = line.match(
    / info: (\S+) (\S+) (A|AAAA|CNAME|HTTPS|SVCB|TXT|MX|NS|SOA|PTR|ANY) IN (\S+)(?: ([0-9.]+))?/
  )
  if (!match) return null
  const latency = match[5] ? `${(Number(match[5]) * 1000).toFixed(1)}ms` : ''
  return {
    client: match[1],
    domain: match[2].replace(/\.$/, ''),
    qtype: match[3],
    rcode: match[4],
    latency
  }
}

const DnsRecordCard: React.FC<Props> = (props) => {
  const { iconOnly, expanded } = props
  const { t } = useTranslation()
  const { appConfig } = useAppConfig()
  const { dnsRecordCardStatus = 'col-span-2', disableAnimations = false } = appConfig || {}
  const location = useLocation()
  const match = location.pathname.includes('/unbound')
  const [records, setRecords] = useState<DnsRecord[]>([])
  const [stats, setStats] = useState<Record<string, string>>({})
  const [rate, setRate] = useState(0)
  const [series, setSeries] = useState(Array(12).fill(0))
  const previousSampleRef = useRef<{ queries: number; time: number } | null>(null)
  const {
    attributes,
    listeners,
    setNodeRef,
    transform: tf,
    transition,
    isDragging
  } = useSortable({
    id: 'dnsrecord'
  })
  const transform = tf ? { x: tf.x, y: tf.y, scaleX: 1, scaleY: 1 } : null

  useEffect(() => {
    let alive = true
    const load = async (): Promise<void> => {
      try {
        const [lines, nextStats] = await Promise.all([getUnboundQueryLog(240), getUnboundStats()])
        if (!alive) return
        const parsed = lines
          .map(parseDnsRecord)
          .filter((record): record is DnsRecord => record !== null)
          .slice(-5)
          .reverse()
        setRecords(parsed)
        setStats(nextStats)
        const queries = Number(nextStats['total.num.queries'] ?? 0)
        const previous = previousSampleRef.current
        const now = Date.now()
        let nextRate = 0
        if (previous && queries >= previous.queries) {
          const elapsed = Math.max(0.1, (now - previous.time) / 1000)
          nextRate = (queries - previous.queries) / elapsed
        }
        previousSampleRef.current = { queries, time: now }
        setRate(nextRate)
        setSeries((prev) => [...prev.slice(1), nextRate])
      } catch {
        if (alive) {
          setRecords([])
          setStats({})
        }
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), 2000)
    return (): void => {
      alive = false
      window.clearInterval(timer)
    }
  }, [])

  const chartData = useMemo(() => {
    return {
      labels: Array(12).fill(''),
      datasets: [
        {
          data: series,
          fill: true,
          backgroundColor: (context: ScriptableContext<'line'>) => {
            const chart = context.chart
            const { ctx, chartArea } = chart
            if (!chartArea) return 'transparent'
            const gradient = ctx.createLinearGradient(0, chartArea.top, 0, chartArea.bottom)
            const baseColor = match ? '6, 182, 212' : '161, 161, 170'
            gradient.addColorStop(0, `rgba(${baseColor}, 0.8)`)
            gradient.addColorStop(1, `rgba(${baseColor}, 0)`)
            return gradient
          },
          borderColor: 'transparent',
          pointRadius: 0,
          pointHoverRadius: 0,
          tension: 0.4
        }
      ]
    }
  }, [series, match])

  const chartOptions: ChartOptions<'line'> = {
    responsive: true,
    maintainAspectRatio: false,
    plugins: { legend: { display: false } },
    scales: { x: { display: false }, y: { display: false } },
    elements: { line: { borderWidth: 0 } },
    interaction: { intersect: false },
    animation: { duration: 0 }
  }

  if (iconOnly) {
    return (
      <SiderItem
        className={dnsRecordCardStatus}
        title={t('sider.cards.dnsRecords')}
        route="/unbound"
        icon={<TbWorldWww className="text-[20px]" />}
        expanded={expanded}
      />
    )
  }

  const totalQueries = Number(stats['total.num.queries'] ?? 0)
  const cacheHits = Number(stats['total.num.cachehits'] ?? 0)
  const cacheHitRate = totalQueries > 0 ? ((cacheHits / totalQueries) * 100).toFixed(1) : '0.0'
  const latest = records[0]
  const foreground = match ? 'text-primary-foreground' : 'text-foreground'

  return (
    <div
      style={{
        position: 'relative',
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 'calc(infinity)' : undefined
      }}
      className={`${dnsRecordCardStatus} dns-record-card`}
    >
      <Card
        fullWidth
        ref={setNodeRef}
        {...attributes}
        {...listeners}
        className={`${match ? 'bg-primary' : 'hover:bg-primary/30'} ${disableAnimations ? '' : `motion-reduce:transition-transform-background ${isDragging ? 'scale-[0.95] tap-highlight-transparent' : ''}`}`}
      >
        <div className="pointer-events-none absolute left-0 top-0 h-full w-full overflow-hidden rounded-[14px]">
          <Line data={chartData} options={chartOptions} />
        </div>
        <CardBody className="pointer-events-none pb-1 pt-0 px-0">
          <div className="flex justify-between">
            <Button
              isIconOnly
              className="pointer-events-none bg-transparent"
              variant="flat"
              color="default"
            >
              <TbWorldWww className={`${foreground} text-[24px]`} />
            </Button>
            <div className={`w-full p-2 ${foreground}`}>
              <div className="flex justify-between">
                <div className="mr-2 w-full text-right">{cacheHitRate}% 缓存命中</div>
                <TbDatabase className="h-[24px] w-[24px]" />
              </div>
              <div className="flex justify-between">
                <div className="mr-2 w-full text-right">{rate.toFixed(1)} 次/秒</div>
                <TbBolt className="h-[24px] w-[24px]" />
              </div>
            </div>
          </div>
        </CardBody>
        <CardFooter className="pointer-events-none pt-1">
          <div className="flex w-full items-end justify-between gap-2">
            <h3 className={`text-md font-bold sider-card-title ${foreground}`}>
              {t('sider.cards.dnsRecords')}
            </h3>
            <div
              className={`min-w-0 text-right text-[10px] ${match ? 'text-primary-foreground/80' : 'opacity-60'}`}
            >
              <div className="truncate">
                {latest ? `${latest.domain} · ${latest.qtype} · ${latest.latency}` : '暂无查询'}
              </div>
              <div>
                总计 {totalQueries} · 命中 {cacheHits}
              </div>
            </div>
          </div>
        </CardFooter>
      </Card>
    </div>
  )
}

export default DnsRecordCard
