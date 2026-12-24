import { Button, Chip, Divider, Input, Switch } from '@heroui/react'
import BasePage from '@renderer/components/base/base-page'
import SettingCard from '@renderer/components/base/base-setting-card'
import SettingItem from '@renderer/components/base/base-setting-item'
import React, { useCallback, useEffect, useState } from 'react'
import {
  getUnboundConfig,
  getUnboundGeneratedConfig,
  getUnboundStatus,
  patchUnboundConfig,
  restartUnbound,
  startUnbound,
  stopUnbound
} from '@renderer/utils/ipc'
import type { IUnboundConfig, IUnboundStatus } from '../../../shared/unbound'

const Unbound: React.FC = () => {
  const [config, setConfig] = useState<IUnboundConfig | null>(null)
  const [status, setStatus] = useState<IUnboundStatus | null>(null)
  const [generated, setGenerated] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')

  const refresh = useCallback(async (): Promise<void> => {
    const [nextConfig, nextStatus, nextGenerated] = await Promise.all([
      getUnboundConfig(),
      getUnboundStatus(),
      getUnboundGeneratedConfig()
    ])
    setConfig(nextConfig)
    setStatus(nextStatus)
    setGenerated(nextGenerated)
  }, [])

  useEffect(() => {
    void refresh()
    const timer = window.setInterval(() => {
      void getUnboundStatus().then(setStatus)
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
        <SettingItem title="监听端口（仅 127.0.0.1）" divider>
          <Input
            size="sm"
            className="w-32"
            type="number"
            value={String(config.port)}
            onValueChange={(value) => setConfig({ ...config, port: Number(value) || 15353 })}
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

      <SettingCard title="生成的 Unbound 配置">
        <pre className="max-h-96 overflow-auto whitespace-pre-wrap text-xs">
          {generated || '尚未生成。启用后保存并应用，Mihomo 重新生成配置时会同步生成。'}
        </pre>
      </SettingCard>
    </BasePage>
  )
}

export default Unbound
