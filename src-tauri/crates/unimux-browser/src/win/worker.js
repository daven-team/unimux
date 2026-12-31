// Runs in a worker of a frame of another site before the worker does. Its requests are the frame's, and nothing keeps the frame
// until they were refused: so here nothing is sent at all. As in `page.js` nothing asks an array how it is read.
(() => {
  const { apply, construct, defineProperty, getOwnPropertyDescriptor, getPrototypeOf } = Reflect
  const Ask = Request
  const Wrong = TypeError
  const { get } = getOwnPropertyDescriptor(Request.prototype, 'method')
  const url = getOwnPropertyDescriptor(Request.prototype, 'url').get
  const upper = String.prototype.toUpperCase
  // Only for this script: the worker does not find it any more.
  const tell = self.unimuxRefused
  delete self.unimuxRefused
  const fetch = self.fetch
  const isRead = (method) => method === 'GET' || method === 'HEAD' || method === 'OPTIONS'
  const put = (name, value) => {
    for (let at = self; at; at = getPrototypeOf(at)) {
      if (getOwnPropertyDescriptor(at, name)) defineProperty(at, name, { __proto__: null, value, writable: true, enumerable: true, configurable: true })
    }
  }
  put('fetch', async function (...args) {
    const request = construct(Ask, args)
    const method = apply(get, request, [])
    if (!isRead(method)) {
      if (tell) tell(`${method} ${apply(url, request, [])}`)
      throw new Wrong('Failed to fetch')
    }
    return apply(fetch, self, [request])
  })
  if (self.XMLHttpRequest) {
    const on = XMLHttpRequest.prototype
    const open = on.open
    on.open = function (...args) {
      if (args.length > 1) {
        // Once: an object can say something else each time.
        args[0] = `${args[0]}`
        args[1] = `${args[1]}`
        if (!isRead(apply(upper, args[0], []))) {
          if (tell) tell(`${args[0]} ${args[1]}`)
          throw new Wrong('Failed to open')
        }
      }
      return apply(open, this, args)
    }
  }
})()
