// Runs in every document before its page does, in the world of the page: what is not for pages is taken away here, where the
// browser has no setting for it. The page can change everything it can reach, so nothing here is looked up later: what is needed
// is kept now. NONCE is a word that no page can know.
(() => {
  const { apply, defineProperty, deleteProperty, getOwnPropertyDescriptor } = Reflect
  const own = window
  const { dispatchEvent } = EventTarget.prototype
  const Ask = Event
  const Told = CustomEvent
  const Wrong = TypeError
  const { toLowerCase: lower, toUpperCase: upper } = String.prototype
  const { get, set } = WeakMap.prototype
  const isRead = (method) => {
    const text = apply(upper, method, [])
    return text === 'GET' || text === 'HEAD' || text === 'OPTIONS'
  }
  // The other script answers (`world.js`): yes only while the page is the user's.
  const isUsers = () => !apply(dispatchEvent, own, [new Ask('NONCE', { cancelable: true })])
  // Whether nothing may be sent from here, because the page may be gone before it could be held.
  const isMute = () => !apply(dispatchEvent, own, [new Ask('NONCE-mute', { cancelable: true })])
  const tell = (text) => apply(dispatchEvent, own, [new Told('NONCE-told', { detail: text })])

  const strip = (view) => {
    const put = (on, name, value) => defineProperty(on, name, { value, writable: true, enumerable: true, configurable: true })
    const parts = [
      () => {
        // They outlive their page, and then nobody holds what they send. The other two open windows that ask the user.
        for (const name of ['serviceWorker', 'registerProtocolHandler', 'unregisterProtocolHandler']) {
          deleteProperty(view.Navigator.prototype, name)
        }
      },
      // It opens a page of the browser over this one, and every script waits for its end.
      () => put(view, 'print', function print() {}),
      () => {
        const on = view.Document.prototype
        const run = on.execCommand
        put(on, 'execCommand', function execCommand(name, isShown, value) {
          // Once: an object can say something else each time.
          const text = apply(lower, `${name}`, [])
          if (text === 'print') return false
          if ((text === 'copy' || text === 'cut' || text === 'paste') && !isUsers()) return false
          return apply(run, this, [text, isShown, value])
        })
      },
      () => {
        for (const on of [view.HTMLInputElement.prototype, view.HTMLSelectElement.prototype]) {
          const show = on.showPicker
          if (show) {
            put(on, 'showPicker', function showPicker() {
              if (isUsers()) apply(show, this, [])
            })
          }
        }
      },
      () => {
        const { fetch, Request } = view
        const method = getOwnPropertyDescriptor(Request.prototype, 'method').get
        const url = getOwnPropertyDescriptor(Request.prototype, 'url').get
        const send = async (args) => {
          // Once: what it is made of can say something else each time.
          const request = new Request(...args)
          const name = apply(method, request, [])
          if (isRead(name)) return apply(fetch, view, [request])
          tell(`${name} ${apply(url, request, [])}`)
          throw new Wrong('Failed to fetch')
        }
        put(view, 'fetch', function (...args) {
          return isMute() ? send(args) : apply(fetch, view, args)
        })
      },
      () => {
        const on = view.Navigator.prototype
        const send = on.sendBeacon
        put(on, 'sendBeacon', function sendBeacon(...args) {
          if (!isMute()) return apply(send, this, args)
          tell(`POST ${args[0]}`)
          return false
        })
      },
      () => {
        const on = view.XMLHttpRequest.prototype
        const { open, send } = on
        const writes = new WeakMap()
        put(on, 'open', function (method, to, ...more) {
          const [name, address] = [`${method}`, `${to}`]
          apply(set, writes, [this, isRead(name) ? '' : `${name} ${address}`])
          return apply(open, this, [name, address, ...more])
        })
        put(on, 'send', function (...args) {
          const what = apply(get, writes, [this])
          if (!what || !isMute()) return apply(send, this, args)
          tell(what)
          throw new Wrong('Failed to send')
        })
      },
      () => {
        // An empty window is there before anybody else can take something away in it.
        const open = view.open
        const opened = (args) => {
          const got = apply(open, view, args)
          if (got) strip(got)
          return got
        }
        put(view, 'open', function open(...args) {
          return opened(args)
        })
        const on = view.Document.prototype
        const begin = on.open
        put(on, 'open', function open(...args) {
          return args.length > 2 ? opened(args) : apply(begin, this, args)
        })
      },
    ]
    for (let at = 0; at < parts.length; at += 1) {
      try {
        parts[at]()
      } catch {
        // A window of another site: nothing of it can be reached, by the page neither.
      }
    }
  }
  strip(own)
})()
