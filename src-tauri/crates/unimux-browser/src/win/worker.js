// Runs in a worker of a frame of another site before the worker does. Its requests are the frame's, and nothing keeps the frame
// until they were refused: so here nothing is sent at all.
(() => {
  const { apply, defineProperty, getOwnPropertyDescriptor, getPrototypeOf } = Reflect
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
      if (getOwnPropertyDescriptor(at, name)) defineProperty(at, name, { value, writable: true, enumerable: true, configurable: true })
    }
  }
  put('fetch', async function (what, how) {
    const request = new Ask(what, how)
    const method = apply(get, request, [])
    if (!isRead(method)) {
      tell?.(`${method} ${apply(url, request, [])}`)
      throw new Wrong('Failed to fetch')
    }
    return apply(fetch, self, [request])
  })
  if (self.XMLHttpRequest) {
    const on = XMLHttpRequest.prototype
    const open = on.open
    on.open = function (method, to, ...more) {
      const [text, address] = [`${method}`, `${to}`]
      if (!isRead(apply(upper, text, []))) {
        tell?.(`${text} ${address}`)
        throw new Wrong('Failed to open')
      }
      return apply(open, this, [text, address, ...more])
    }
  }
})()
