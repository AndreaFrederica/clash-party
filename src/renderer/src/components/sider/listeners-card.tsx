import { Card, CardBody, CardFooter } from '@heroui/react'
import { TbNetwork } from 'react-icons/tb'
import { useLocation } from 'react-router-dom'
import { useSortable } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { useAppConfig } from '@renderer/hooks/use-app-config'
import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { getManagedListeners } from '@renderer/utils/ipc'
import type { IManagedListener } from '../../../../shared/listeners'
import SiderItem from './sider-item'

interface Props {
  iconOnly?: boolean
  expanded?: boolean
}

const ListenersCard: React.FC<Props> = (props) => {
  const { iconOnly, expanded } = props
  const { t } = useTranslation()
  const { appConfig } = useAppConfig()
  const { listenersCardStatus = 'col-span-1', disableAnimations = false } = appConfig || {}
  const location = useLocation()
  const match = location.pathname.includes('/listeners')
  const [listeners, setListeners] = useState<IManagedListener[]>([])
  const {
    attributes,
    listeners: dragListeners,
    setNodeRef,
    transform: tf,
    transition,
    isDragging
  } = useSortable({
    id: 'listeners'
  })
  const transform = tf ? { x: tf.x, y: tf.y, scaleX: 1, scaleY: 1 } : null

  useEffect(() => {
    let alive = true
    const load = async (): Promise<void> => {
      try {
        const next = await getManagedListeners()
        if (alive) setListeners(next)
      } catch {
        // Ignore transient read errors while core reloads.
      }
    }
    void load()
    const timer = window.setInterval(() => void load(), 3000)
    return (): void => {
      alive = false
      window.clearInterval(timer)
    }
  }, [])

  if (iconOnly) {
    return (
      <SiderItem
        className={listenersCardStatus}
        title={t('sider.cards.listeners')}
        route="/listeners"
        icon={<TbNetwork className="text-[20px]" />}
        expanded={expanded}
      />
    )
  }

  const enabledCount = listeners.filter((listener) => listener.enabled).length
  const foreground = match ? 'text-primary-foreground' : 'text-foreground'

  return (
    <div
      style={{
        position: 'relative',
        transform: CSS.Transform.toString(transform),
        transition,
        zIndex: isDragging ? 'calc(infinity)' : undefined
      }}
      className={`${listenersCardStatus} listeners-card`}
    >
      <Card
        fullWidth
        ref={setNodeRef}
        {...attributes}
        {...dragListeners}
        className={`${match ? 'bg-primary' : 'hover:bg-primary/30'} ${disableAnimations ? '' : `motion-reduce:transition-transform-background ${isDragging ? 'scale-[0.95] tap-highlight-transparent' : ''}`}`}
      >
        <CardBody className="pointer-events-none pb-1 pt-2 px-2">
          <div className="flex items-start justify-between">
            <div className={`flex items-center gap-2 ${foreground}`}>
              <TbNetwork className="text-[28px]" />
              <span className="font-mono text-2xl font-bold">{enabledCount}</span>
            </div>
            <span
              className={`rounded-full bg-default-100 px-2 py-0.5 text-[10px] ${match ? 'text-primary-foreground' : 'opacity-70'}`}
            >
              共 {listeners.length}
            </span>
          </div>
          <div
            className={`mt-1 text-[11px] ${match ? 'text-primary-foreground/80' : 'opacity-60'}`}
          >
            {enabledCount > 0 ? 'HTTP/SOCKS 出口' : '尚未配置代理入口'}
          </div>
        </CardBody>
        <CardFooter className="pt-1">
          <h3 className={`text-md font-bold sider-card-title ${foreground}`}>
            {t('sider.cards.listeners')}
          </h3>
        </CardFooter>
      </Card>
    </div>
  )
}

export default ListenersCard
