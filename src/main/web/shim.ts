/**
 * Browser implementation of the preload `window.electron` bridge. It speaks a
 * small authenticated WebSocket RPC protocol to the main-process web server.
 * The string is served as /web-shim.js before the normal renderer bundle.
 */
export const WEB_SHIM_SOURCE = String.raw`(() => {
  'use strict'
  const platform = __PLATFORM__
  const pending = new Map()
  const openWaiters = []
  const subscriptions = new Map()
  let sequence = 0
  let socket = null
  let csrf = ''
  let connectTimer = null

  const rejectPending = (reason) => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new Error(reason))
    }
    pending.clear()
  }

  const sendMessage = (message) => {
    if (!socket || socket.readyState !== WebSocket.OPEN) return false
    try {
      socket.send(JSON.stringify(message))
      return true
    } catch {
      return false
    }
  }

  const invoke = (channel, ...args) => {
    return new Promise((resolve, reject) => {
      const run = () => {
        const id = ++sequence
        const timer = setTimeout(() => {
          if (pending.delete(id)) reject(new Error('Web bridge timeout: ' + channel))
        }, 60000)
        pending.set(id, { resolve, reject, timer })
        if (!sendMessage({ type: 'invoke', id, channel, args, csrf })) {
          clearTimeout(timer)
          pending.delete(id)
          reject(new Error('Web bridge is not connected'))
        }
      }
      if (socket && socket.readyState === WebSocket.OPEN) run()
      else openWaiters.push(run)
    })
  }

  const connect = async () => {
    if (connectTimer) {
      clearTimeout(connectTimer)
      connectTimer = null
    }
    try {
      const response = await fetch('/api/session', { credentials: 'same-origin' })
      if (!response.ok) {
        setTimeout(() => location.reload(), 1200)
        return
      }
      const session = await response.json()
      csrf = session.csrfToken || ''
    } catch {
      connectTimer = setTimeout(connect, 1500)
      return
    }
    const scheme = location.protocol === 'https:' ? 'wss:' : 'ws:'
    socket = new WebSocket(scheme + '//' + location.host + '/ws')
    socket.addEventListener('open', () => {
      while (openWaiters.length) openWaiters.shift()()
    })
    socket.addEventListener('message', (event) => {
      let message
      try {
        message = JSON.parse(event.data)
      } catch {
        return
      }
      if (message.type === 'result') {
        const entry = pending.get(message.id)
        if (!entry) return
        clearTimeout(entry.timer)
        pending.delete(message.id)
        if (message.ok) entry.resolve(message.value)
        else entry.reject(new Error(message.error || 'Web bridge error'))
      } else if (message.type === 'event') {
        const handlers = subscriptions.get(message.channel)
        if (handlers) for (const handler of [...handlers]) handler({}, ...(message.args || []))
      }
    })
    socket.addEventListener('close', () => {
      socket = null
      rejectPending('Web bridge disconnected')
      connectTimer = setTimeout(connect, 1500)
    })
    socket.addEventListener('error', () => {
      try { socket.close() } catch {}
    })
  }

  window.electron = {
    ipcRenderer: {
      invoke,
      send: () => {},
      on: (channel, handler) => {
        let handlers = subscriptions.get(channel)
        if (!handlers) {
          handlers = new Set()
          subscriptions.set(channel, handlers)
        }
        handlers.add(handler)
        return () => {
          handlers.delete(handler)
          if (handlers.size === 0) subscriptions.delete(channel)
        }
      },
      removeListener: (channel, handler) => {
        const handlers = subscriptions.get(channel)
        if (handlers) handlers.delete(handler)
      },
      removeAllListeners: (channel) => {
        subscriptions.delete(channel)
      }
    },
    process: { platform }
  }
  window.api = {
    webUtils: {
      getPathForFile: (file) => (file && file.name) || ''
    }
  }
  connect()
})()`
