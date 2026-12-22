// How the pages of the app send commands (`tauri::Builder::invoke_system`): Tauri's own script (scripts/ipc-protocol.js and
// process-ipc-message-fn.js of tauri 2.13.0) for desktop, plus the check at its start.
//
// WebView2 runs initialization scripts in subframes too, whatever Tauri asks for, and Tauri counts every custom scheme of the
// app as a local origin, the HTML pages of the Dashboard included. So the invoke key, which this script is the only one to
// carry, must not exist in a frame: there the object Tauri made just before is frozen while it is still empty, and the later
// scripts of Tauri fail to put `invoke` and the rest into it. test/invoke-system.test.ts holds both halves.
;(function () {
  if (window !== window.top) {
    Object.freeze(window.__TAURI_INTERNALS__.plugins)
    Object.freeze(window.__TAURI_INTERNALS__)
    return
  }

  // Only in this closure, never on `window`.
  const invokeKey = __INVOKE_KEY__
  const SERIALIZE_TO_IPC_FN = '__TAURI_TO_IPC_KEY__'
  let customProtocolIpcFailed = false

  function processIpcMessage(message) {
    if (message instanceof ArrayBuffer || ArrayBuffer.isView(message) || Array.isArray(message)) {
      return { contentType: 'application/octet-stream', data: message }
    }
    const data = JSON.stringify(message, (_k, val) => {
      if (val instanceof Map) return Object.fromEntries(val.entries())
      if (val instanceof Uint8Array) return Array.from(val)
      if (val instanceof ArrayBuffer) return Array.from(new Uint8Array(val))
      if (typeof val === 'object' && val !== null && SERIALIZE_TO_IPC_FN in val) return val[SERIALIZE_TO_IPC_FN]()
      return val
    })
    return { contentType: 'application/json', data }
  }

  function sendIpcMessage(message) {
    const { cmd, callback, error, payload, options } = message

    if (customProtocolIpcFailed) {
      const { data } = processIpcMessage({
        cmd,
        callback,
        error,
        options: { ...options, customProtocolIpcBlocked: true },
        payload,
        __TAURI_INVOKE_KEY__: invokeKey
      })
      // `window.ipc` is wry's.
      window.ipc.postMessage(data)
      return
    }

    const { contentType, data } = processIpcMessage(payload)
    const headers = new Headers((options && options.headers) || {})
    headers.set('Content-Type', contentType)
    headers.set('Tauri-Callback', callback)
    headers.set('Tauri-Error', error)
    headers.set('Tauri-Invoke-Key', invokeKey)

    fetch(window.__TAURI_INTERNALS__.convertFileSrc(cmd, 'ipc'), { method: 'POST', body: data, headers })
      .then((response) => {
        const callbackId = response.headers.get('Tauri-Response') === 'ok' ? callback : error
        switch ((response.headers.get('content-type') || '').split(',')[0]) {
          case 'application/json':
            return response.json().then((r) => [callbackId, r])
          case 'text/plain':
            return response.text().then((r) => [callbackId, r])
          default:
            return response.arrayBuffer().then((r) => [callbackId, r])
        }
      })
      .then(
        ([callbackId, data]) => {
          window.__TAURI_INTERNALS__.runCallback(callbackId, data)
        },
        (e) => {
          console.warn('IPC custom protocol failed, Tauri will now use the postMessage interface instead', e)
          customProtocolIpcFailed = true
          sendIpcMessage(message)
        }
      )
  }

  Object.defineProperty(window.__TAURI_INTERNALS__, 'postMessage', { value: sendIpcMessage })
})()
