export type ManagedListenerType = 'mixed' | 'http' | 'socks'

export interface IManagedListener {
  id: string
  name: string
  enabled: boolean
  type: ManagedListenerType
  listen: string
  port: number
  /** Mihomo proxy group or concrete proxy name, used as the inbound SpecialProxy. */
  proxy: string
  username: string
  password: string
  udp: boolean
}

export const DEFAULT_MANAGED_LISTENER: Omit<IManagedListener, 'id'> = {
  name: '',
  enabled: true,
  type: 'mixed',
  listen: '127.0.0.1',
  port: 11080,
  proxy: 'DIRECT',
  username: '',
  password: '',
  udp: true
}
