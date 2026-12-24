import { Card, CardBody } from '@heroui/react'
import { TbWorldWww } from 'react-icons/tb'
import { useLocation } from 'react-router-dom'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getUnboundQueryLog } from '@renderer/utils/ipc'
import SiderItem from './sider-item'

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
        const lines = await getUnboundQueryLog(240)
        if (!alive) return
        const parsed = lines
          .map(parseDnsRecord)
          .filter((record): record is DnsRecord => record !== null)
          .slice(-5)
          .reverse()
        setRecords(parsed)
      } catch {
        if (alive) setRecords([])
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), 2000)
    return (): void => {
      alive = false
      window.clearInterval(timer)
    }
  }, [])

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
        <CardBody className="pointer-events-none gap-1 px-3 py-2">
          <div className="flex items-center gap-2">
            <TbWorldWww
              className={`${match ? 'text-primary-foreground' : 'text-foreground'} text-[24px]`}
            />
            <h3
              className={`text-md font-bold sider-card-title ${match ? 'text-primary-foreground' : 'text-foreground'}`}
            >
              {t('sider.cards.dnsRecords')}
            </h3>
            <span
              className={`ml-auto text-[10px] ${match ? 'text-primary-foreground/80' : 'opacity-60'}`}
            >
              实时 · 最近 {records.length} 条
            </span>
          </div>
          {records.length === 0 ? (
            <div className={`py-2 text-xs ${match ? 'text-primary-foreground/80' : 'opacity-60'}`}>
              暂无 DNS 解析记录
            </div>
          ) : (
            <div className="flex flex-col gap-1">
              {records.map((record, index) => (
                <div
                  key={`${record.domain}-${record.qtype}-${index}`}
                  className="flex min-w-0 items-center gap-1.5 text-[11px] leading-4"
                >
                  <span
                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${record.rcode === 'NOERROR' ? 'bg-success' : record.rcode === 'NXDOMAIN' ? 'bg-warning' : 'bg-danger'}`}
                  />
                  <span
                    className={`min-w-0 flex-1 truncate font-mono ${match ? 'text-primary-foreground' : ''}`}
                    title={`${record.domain} ${record.qtype} ${record.rcode}`}
                  >
                    {record.domain}
                  </span>
                  <span
                    className={`shrink-0 font-mono opacity-70 ${match ? 'text-primary-foreground' : ''}`}
                  >
                    {record.qtype}
                  </span>
                  <span
                    className={`w-14 shrink-0 text-right font-mono opacity-70 ${match ? 'text-primary-foreground' : ''}`}
                  >
                    {record.latency}
                  </span>
                </div>
              ))}
            </div>
          )}
          <div
            className={`flex items-center justify-between text-[10px] ${match ? 'text-primary-foreground/80' : 'opacity-60'}`}
          >
            <span className="truncate">{records[0]?.client ?? 'Unbound DNS'}</span>
            <span>{records[0]?.rcode ?? ''} · 点击查看全部</span>
          </div>
        </CardBody>
      </Card>
    </div>
  )
}

export default DnsRecordCard
