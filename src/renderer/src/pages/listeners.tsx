import {
  Autocomplete,
  AutocompleteItem,
  Button,
  Card,
  CardBody,
  Chip,
  Input,
  Select,
  SelectItem,
  Switch
} from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { getManagedListeners, mihomoProxies, patchManagedListeners } from '@renderer/utils/ipc'
import { TbPlus, TbTrash } from 'react-icons/tb'
import type { IManagedListener, ManagedListenerType } from '../../../shared/listeners'

interface ProxyOption {
  name: string
  kind: 'group' | 'node'
  type: string
  alive: boolean
}

const randomPassword = (): string => {
  const bytes = crypto.getRandomValues(new Uint8Array(18))
  return Array.from(bytes, (value) => value.toString(16).padStart(2, '0')).join('')
}

const Listeners: React.FC = () => {
  const [listeners, setListeners] = useState<IManagedListener[]>([])
  const [options, setOptions] = useState<ProxyOption[]>([])
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  const [dirty, setDirty] = useState(false)

  const loadProxies = useCallback(async (): Promise<void> => {
    try {
      const proxies = await mihomoProxies()
      const nextOptions: ProxyOption[] = []
      for (const [name, item] of Object.entries(proxies.proxies ?? {})) {
        if (name === 'GLOBAL' || name === 'COMPATIBLE') continue
        nextOptions.push({
          name,
          kind: 'all' in item ? 'group' : 'node',
          type: item.type ?? '',
          alive: item.alive !== false
        })
      }
      nextOptions.sort((a, b) => {
        if (a.kind !== b.kind) return a.kind === 'group' ? -1 : 1
        return a.name.localeCompare(b.name, 'zh-CN')
      })
      setOptions(nextOptions)
    } catch {
      // Core may still be starting; keep any previously loaded targets.
    }
  }, [])

  useEffect(() => {
    let alive = true
    void Promise.all([getManagedListeners(), loadProxies()]).then(([next]) => {
      if (alive) setListeners(next)
    })
    return (): void => {
      alive = false
    }
  }, [loadProxies])

  const enabledCount = useMemo(
    () => listeners.filter((listener) => listener.enabled).length,
    [listeners]
  )
  const optionByName = useMemo(
    () => new Map(options.map((option) => [option.name, option])),
    [options]
  )

  const update = (id: string, patch: Partial<IManagedListener>): void => {
    setDirty(true)
    setListeners((previous) =>
      previous.map((listener) => (listener.id === id ? { ...listener, ...patch } : listener))
    )
  }

  const addListener = (): void => {
    const usedPorts = new Set(listeners.map((listener) => listener.port))
    let port = 11080
    while (usedPorts.has(port)) port++
    const defaultGroup = options.find((option) => option.kind === 'group')?.name ?? ''
    const next: IManagedListener = {
      id: crypto.randomUUID(),
      name: `sub2api-${listeners.length + 1}`,
      enabled: true,
      type: 'mixed',
      listen: '127.0.0.1',
      port,
      proxy: defaultGroup,
      username: `s2a_${listeners.length + 1}`,
      password: randomPassword(),
      udp: true
    }
    setListeners((previous) => [...previous, next])
    setDirty(true)
    setMessage('')
  }

  const save = async (): Promise<void> => {
    if (busy) return
    setBusy(true)
    setMessage('')
    try {
      const saved = await patchManagedListeners(listeners)
      setListeners(saved)
      setDirty(false)
      setMessage('保存成功，Mihomo 已重新加载，代理入口已生效。')
      await loadProxies()
    } catch (error) {
      setMessage(`保存失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <BasePage
      title="代理入口"
      header={
        <div className="flex items-center gap-2">
          <Chip size="sm" variant="flat" color="primary">
            {enabledCount} / {listeners.length} 已启用
          </Chip>
          <Button
            className="app-nodrag"
            size="sm"
            color="primary"
            startContent={<TbPlus />}
            onPress={addListener}
          >
            新增入口
          </Button>
          <Button
            className="app-nodrag"
            size="sm"
            color="success"
            isLoading={busy}
            isDisabled={!dirty}
            onPress={() => void save()}
          >
            保存并应用
          </Button>
        </div>
      }
    >
      <div className="space-y-3 p-3">
        <div className="rounded-medium bg-default-100 p-3 text-sm leading-6 opacity-80">
          每个入口都是一个独立的本地标准 HTTP/SOCKS 代理端口，可直接填入 sub2api
          的账号级代理或地区出口代理 URL。
          「出口目标」使用与代理页相同的节点/代理组列表；选择代理组后，在标准代理页切换组内节点即可让此入口跟随变化。
          订阅刷新、规则重建不会覆盖这里的入口。
        </div>
        {message && (
          <div
            className={`text-sm ${message.startsWith('保存失败') ? 'text-danger' : 'text-success'}`}
          >
            {message}
          </div>
        )}
        {listeners.length === 0 ? (
          <Card>
            <CardBody className="items-center gap-3 p-8 text-center">
              <TbPlus className="text-3xl opacity-50" />
              <div className="text-sm opacity-70">
                还没有 managed listener。为 sub2api 添加一个独立出口端口即可开始。
              </div>
              <Button color="primary" onPress={addListener}>
                新增第一个代理入口
              </Button>
            </CardBody>
          </Card>
        ) : (
          listeners.map((listener, index) => {
            const selectedOption = optionByName.get(listener.proxy)
            const targetMissing = options.length > 0 && listener.enabled && !selectedOption
            return (
              <Card key={listener.id}>
                <CardBody className="gap-3 p-3">
                  <div className="flex flex-wrap items-center gap-2">
                    <Switch
                      size="sm"
                      aria-label="启用代理入口"
                      isSelected={listener.enabled}
                      onValueChange={(enabled) => update(listener.id, { enabled })}
                    />
                    <Chip size="sm" color={listener.enabled ? 'success' : 'default'} variant="flat">
                      {listener.enabled ? '已启用' : '已停用'}
                    </Chip>
                    <span className="font-mono text-xs opacity-60">#{index + 1}</span>
                    <span className="text-sm font-semibold">{listener.name || '(未命名入口)'}</span>
                    <Button
                      className="ml-auto"
                      size="sm"
                      color="danger"
                      variant="flat"
                      startContent={<TbTrash />}
                      onPress={() => {
                        setDirty(true)
                        setMessage('')
                        setListeners((previous) =>
                          previous.filter((item) => item.id !== listener.id)
                        )
                      }}
                    >
                      删除
                    </Button>
                  </div>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-2 lg:grid-cols-4">
                    <Input
                      size="sm"
                      label="入口名称"
                      value={listener.name}
                      onValueChange={(name) => update(listener.id, { name })}
                    />
                    <Select
                      size="sm"
                      label="协议"
                      selectedKeys={[listener.type]}
                      disallowEmptySelection
                      onSelectionChange={(keys) =>
                        update(listener.id, {
                          type: String(keys.currentKey ?? 'mixed') as ManagedListenerType
                        })
                      }
                    >
                      <SelectItem key="mixed">Mixed（HTTP + SOCKS）</SelectItem>
                      <SelectItem key="http">HTTP</SelectItem>
                      <SelectItem key="socks">SOCKS5</SelectItem>
                    </Select>
                    <Input
                      size="sm"
                      label="监听地址"
                      placeholder="127.0.0.1"
                      value={listener.listen}
                      onValueChange={(listen) => update(listener.id, { listen })}
                    />
                    <Input
                      size="sm"
                      type="number"
                      label="端口"
                      value={String(listener.port)}
                      onValueChange={(value) => update(listener.id, { port: Number(value) || 0 })}
                    />
                  </div>
                  <Autocomplete
                    size="sm"
                    label="出口目标（与标准节点选择相同的代理组/节点）"
                    placeholder="选择代理组或节点"
                    selectedKey={listener.proxy || null}
                    inputValue={listener.proxy || ''}
                    isInvalid={targetMissing}
                    errorMessage={targetMissing ? '当前配置中不存在该代理组/节点' : undefined}
                    onSelectionChange={(key) =>
                      update(listener.id, { proxy: key === null ? '' : String(key) })
                    }
                    onInputChange={(value) => update(listener.id, { proxy: value })}
                  >
                    {options.map((option) => (
                      <AutocompleteItem key={option.name} textValue={option.name}>
                        <div className="flex w-full items-center gap-2">
                          <span
                            className={`h-2 w-2 rounded-full ${option.alive ? 'bg-success' : 'bg-default-300'}`}
                          />
                          <span className="truncate">{option.name}</span>
                          <span className="ml-auto shrink-0 text-[10px] opacity-60">
                            {option.kind === 'group'
                              ? `代理组 · ${option.type}`
                              : `节点 · ${option.type}`}
                          </span>
                        </div>
                      </AutocompleteItem>
                    ))}
                  </Autocomplete>
                  <div className="grid grid-cols-1 gap-2 md:grid-cols-3">
                    <Input
                      size="sm"
                      label="用户名（可选）"
                      value={listener.username}
                      onValueChange={(username) => update(listener.id, { username })}
                    />
                    <Input
                      size="sm"
                      type="text"
                      label="密码（可选）"
                      value={listener.password}
                      onValueChange={(password) => update(listener.id, { password })}
                    />
                    {listener.type !== 'http' && (
                      <div className="flex items-center gap-2 self-center">
                        <Switch
                          size="sm"
                          isSelected={listener.udp}
                          onValueChange={(udp) => update(listener.id, { udp })}
                        />
                        <span className="text-sm">启用 UDP（SOCKS / Mixed）</span>
                      </div>
                    )}
                  </div>
                  {listener.enabled && listener.proxy && (
                    <div className="rounded-small bg-default-100 p-2 font-mono text-xs">
                      <div className="opacity-60">sub2api 代理 URL 示例：</div>
                      <div className="break-all">
                        http://
                        {listener.username && listener.password
                          ? `${listener.username}:${listener.password}@`
                          : ''}
                        {listener.listen === '0.0.0.0' ? '127.0.0.1' : listener.listen}:
                        {listener.port}
                      </div>
                      {listener.type !== 'http' && (
                        <div className="break-all">
                          socks5h://
                          {listener.username && listener.password
                            ? `${listener.username}:${listener.password}@`
                            : ''}
                          {listener.listen === '0.0.0.0' ? '127.0.0.1' : listener.listen}:
                          {listener.port}
                        </div>
                      )}
                    </div>
                  )}
                </CardBody>
              </Card>
            )
          })
        )}
        <div className="px-1 pb-4 text-xs opacity-60">
          提示：若 sub2api 在 Docker 容器内，Mihomo
          与它需处于同一可达私有网络，并将监听地址设为容器网络内可达地址（如
          0.0.0.0），不要把端口发布到公网。
        </div>
      </div>
    </BasePage>
  )
}

export default Listeners
