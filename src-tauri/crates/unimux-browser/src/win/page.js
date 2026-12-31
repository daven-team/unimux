// Runs in every document before its page does, in the world of the page: what is not for pages is taken away here, where the
// browser has no setting for it. The page can change everything it can reach, so nothing here is looked up later: what is needed
// is kept now. That goes for the language too: no `...` in a call, no `[a, b] =`, no `for of`, which ask an array how it is read,
// and no `{}` for the browser that would have what the page wrote into every object.
(() => {
  const { apply, construct, defineProperty, deleteProperty, getOwnPropertyDescriptor } = Reflect
  const own = window
  const { dispatchEvent } = EventTarget.prototype
  const Ask = Event
  const Told = CustomEvent
  const Near = FocusEvent
  const Wrong = TypeError
  const { toLowerCase: lower, toUpperCase: upper } = String.prototype
  const { get, set } = WeakMap.prototype
  const isRead = (method) => {
    const text = apply(upper, method, [])
    return text === 'GET' || text === 'HEAD' || text === 'OPTIONS'
  }
  // The other script (`world.js`) answers here. The two meet once, now, by a word that no page knows; the page never has this
  // object, and `document.open` does not take its listeners away. No answer is a no.
  const meeting = new EventTarget()
  apply(dispatchEvent, own, [new Near('NONCE', { __proto__: null, relatedTarget: meeting })])
  const say = (what) => apply(dispatchEvent, meeting, [what])
  const has = (what) => !say(new Ask(what, { __proto__: null, cancelable: true }))
  // Whether the page is the user's.
  const isUsers = () => has('users')
  // Whether something may be sent from here: not when the page may be gone before it could be held.
  const maySend = () => has('send')
  const tell = (text) => say(new Told('unsent', { __proto__: null, detail: text }))

  // While writes wait for the user each one is told to us with its whole body, and that takes twenty times its size in our program.
  // So what is very long is not even asked about. Files in a form are not told, however long. Bytes that are no text take more.
  const LONGEST = 6e6
  const A_SECOND = 2e6
  const BYTES = 2
  const { isView } = ArrayBuffer
  const sizes = [
    getOwnPropertyDescriptor(ArrayBuffer.prototype, 'byteLength').get,
    getOwnPropertyDescriptor(Blob.prototype, 'size').get,
  ]
  const toText = URLSearchParams.prototype.toString
  const { forEach } = FormData.prototype
  const clock = performance
  const { now } = Performance.prototype
  const sizeOf = (body) => {
    if (typeof body === 'string') return body.length
    if (!body || typeof body !== 'object') return 0
    if (isView(body)) return body.byteLength * BYTES
    for (let at = 0; at < sizes.length; at += 1) {
      try {
        return apply(sizes[at], body, []) * BYTES
      } catch {
        // Another kind.
      }
    }
    try {
      return apply(toText, body, []).length
    } catch {
      // Another kind.
    }
    let size = 0
    try {
      apply(forEach, body, [(value) => (size += typeof value === 'string' ? value.length : 0)])
    } catch {
      // Nothing that has a size.
    }
    return size
  }
  let poured = 0
  let last = 0
  const isTooMuch = (size) => {
    if (!size || !has('held')) return false
    const at = apply(now, clock, [])
    const left = poured - ((at - last) / 1000) * A_SECOND
    const all = (left > 0 ? left : 0) + size
    if (all > LONGEST) return true
    last = at
    poured = all
    return false
  }

  const strip = (view) => {
    const put = (on, name, value) =>
      defineProperty(on, name, { __proto__: null, value, writable: true, enumerable: true, configurable: true })
    const guard = (on) => {
      const show = on.showPicker
      if (!show) return
      put(on, 'showPicker', function showPicker() {
        if (isUsers()) apply(show, this, [])
      })
    }
    const parts = [
      () => {
        // They outlive their page, and then nobody holds what they send. The other two open windows that ask the user.
        const on = view.Navigator.prototype
        deleteProperty(on, 'serviceWorker')
        deleteProperty(on, 'registerProtocolHandler')
        deleteProperty(on, 'unregisterProtocolHandler')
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
      () => guard(view.HTMLInputElement.prototype),
      () => guard(view.HTMLSelectElement.prototype),
      () => {
        const { fetch, Request } = view
        const method = getOwnPropertyDescriptor(Request.prototype, 'method').get
        const url = getOwnPropertyDescriptor(Request.prototype, 'url').get
        // How long the body is that a request was made with: it does not say that itself.
        const lengths = new WeakMap()
        const bodyOf = (args) => {
          const how = args[1]
          const body = how && (typeof how === 'object' || typeof how === 'function') ? how.body : undefined
          return body === undefined || body === null ? apply(get, lengths, [args[0]]) : sizeOf(body)
        }
        const made = new Proxy(Request, {
          __proto__: null,
          construct(target, args, of) {
            const request = construct(target, args, of)
            apply(set, lengths, [request, bodyOf(args)])
            return request
          },
        })
        put(view, 'Request', made)
        put(Request.prototype, 'constructor', made)
        const refused = async (args) => {
          // Once: what it is made of can say something else each time.
          const request = construct(Request, args)
          const name = apply(method, request, [])
          if (isRead(name)) return apply(fetch, view, [request])
          tell(`${name} ${apply(url, request, [])}`)
          throw new Wrong('Failed to fetch')
        }
        put(view, 'fetch', function (...args) {
          return maySend() && !isTooMuch(bodyOf(args)) ? apply(fetch, view, args) : refused(args)
        })
      },
      () => {
        const on = view.Navigator.prototype
        const send = on.sendBeacon
        put(on, 'sendBeacon', function sendBeacon(...args) {
          if (maySend() && !isTooMuch(sizeOf(args[1]))) return apply(send, this, args)
          tell(`POST ${args[0]}`)
          return false
        })
      },
      () => {
        const on = view.XMLHttpRequest.prototype
        const { open, send } = on
        const writes = new WeakMap()
        put(on, 'open', function (...args) {
          if (args.length > 1) {
            // Once: an object can say something else each time.
            args[0] = `${args[0]}`
            args[1] = `${args[1]}`
            apply(set, writes, [this, isRead(args[0]) ? '' : `${args[0]} ${args[1]}`])
          }
          return apply(open, this, args)
        })
        put(on, 'send', function (...args) {
          const what = apply(get, writes, [this])
          if (!what || (maySend() && !isTooMuch(sizeOf(args[0])))) return apply(send, this, args)
          tell(what)
          throw new Wrong('Failed to send')
        })
      },
      () => {
        // What happens to a form in there is not heard outside.
        const on = view.Element.prototype
        const attach = on.attachShadow
        const watched = (root) => {
          if (root) say(new Near('root', { __proto__: null, relatedTarget: root }))
          return root
        }
        put(on, 'attachShadow', function attachShadow(...args) {
          return watched(apply(attach, this, args))
        })
        // One that is written in the page was made by no script.
        const all = [on, view.ElementInternals.prototype]
        for (let at = 0; at < all.length; at += 1) {
          const its = getOwnPropertyDescriptor(all[at], 'shadowRoot')
          const read = its.get
          its.get = function shadowRoot() {
            return watched(apply(read, this, []))
          }
          defineProperty(all[at], 'shadowRoot', its)
        }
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
          if (args.length > 2) return opened(args)
          const got = apply(begin, this, args)
          // It took what listens in the page away.
          say(new Ask('again'))
          return got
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
