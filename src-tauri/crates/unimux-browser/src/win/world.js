// Runs in every document in a world of its own: the page sees neither it nor what it says. It is there before the page, so it
// hears first. What it goes by is in `unimuxState`, which the engine writes: `isUsers`, whether the page is the user's, and
// `stays`, whether the page must not leave at once.
;(() => {
  if (globalThis.unimuxHears) return
  globalThis.unimuxHears = true
  const is = (name) => globalThis.unimuxState?.[name] === true
  const refuse = (event) => {
    event.preventDefault()
    event.stopImmediatePropagation()
  }

  // The frame that got the key. One that was written by another has no address of its own: whose it is then says its origin, and in
  // a box that has none, the frame around it.
  const place = () => [location.href, origin, ...location.ancestorOrigins].find((one) => /^https?:/.test(one)) ?? ''

  // Told: that the user typed and where, not what. Once in a while is enough. The word comes a moment after the page, so what was typed
  // before it is told then.
  let told = 0
  const tell = (event) => {
    if (!event.isTrusted || Date.now() - told < 500) return
    told = Date.now()
    const at = place()
    const say = () => {
      if (typeof unimuxTyped === 'function') unimuxTyped(at)
      else setTimeout(say, 50)
    }
    say()
  }

  // Lists, calendars and colours are windows of the system: only the user gets them. The clipboard is the user's too.
  const opens = (event) => {
    const at = event.composedPath()[0]
    const field = at instanceof Element ? at.closest('select, input') : null
    if (!field) return false
    if (field instanceof HTMLSelectElement) return !field.multiple && field.size < 2
    return ['date', 'datetime-local', 'month', 'week', 'time', 'color'].includes(field.type) && event.type !== 'mousedown'
  }
  const guard = (event) => {
    if (is('isUsers')) return
    if (event.type !== 'keydown') {
      if (opens(event)) event.preventDefault()
      return
    }
    const key = event.key?.toLowerCase()
    const isClipboard =
      ((event.ctrlKey || event.metaKey) && ['c', 'x', 'v', 'insert'].includes(key)) ||
      (event.shiftKey && ['insert', 'delete'].includes(key))
    const isOpening = [' ', 'enter', 'f4'].includes(key) || (event.altKey && ['arrowdown', 'arrowup'].includes(key))
    if (isClipboard || (isOpening && opens(event))) event.preventDefault()
  }

  // A page that goes sends its last words. While they are held it hears nothing of its end, and it stays until those of before
  // were refused: the browser lets go of what waits as soon as the page is gone.
  let isGoing = false
  const wait = () => {
    const end = performance.now() + 60
    while (performance.now() < end);
  }
  const leave = (event) => {
    if (!is('stays')) return
    event.stopImmediatePropagation()
    if (event.type === 'pagehide') isGoing = true
    if (event.type === 'beforeunload') scheduler.postTask(wait, { priority: 'user-blocking' })
    if (event.type !== 'unload') wait()
  }

  const listen = () => {
    const on = (kinds, hear) => kinds.forEach((kind) => addEventListener(kind, hear, { capture: true, passive: false }))
    on(['keydown', 'beforeinput', 'paste', 'drop'], tell)
    on(['mousedown', 'click', 'keydown'], guard)
    on(['beforeunload', 'pagehide', 'unload'], leave)
    on(['visibilitychange'], (event) => {
      if (isGoing) event.stopImmediatePropagation()
    })
    // `page.js` asks whether the page is the user's, whether it may send, and says what it did not send.
    on(['NONCE'], (event) => {
      event.stopImmediatePropagation()
      if (is('isUsers')) event.preventDefault()
    })
    on(['NONCE-mute'], (event) => {
      event.stopImmediatePropagation()
      if (is('stays')) event.preventDefault()
    })
    on(['NONCE-told'], (event) => {
      event.stopImmediatePropagation()
      if (typeof unimuxRefused === 'function') unimuxRefused(`${event.detail}`)
    })
  }
  listen()
  // `document.open` takes every listener away, and all that was in the document.
  let root = document.documentElement
  new MutationObserver(() => {
    if (document.documentElement === root) return
    root = document.documentElement
    listen()
  }).observe(document, { childList: true })
})()
