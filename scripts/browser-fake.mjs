// A browser beside a chat without a browser, for looking at its panel (verify-browser-panel.mjs): `window.mc.browser` answers from
// here, and the page of the other process is a picture over the window that goes where `place` says, a moment late as the real one.
// It is a child of <html>, not of the body, so the app does not take it for something of its own.

/** Runs in the page before its own scripts. */
export const FAKE_BROWSER = `(${String(() => {
  const heard = {};
  const say = (channel, ...args) => { for (const each of heard[channel] ?? []) each(...args); };
  const late = 34;
  let view = null;
  let steps = [];
  const fake = window.__browser = { asked: [], places: [], page: null, frames: [], say, stillMs: 45 };

  /** One made-up page, laid out by its width. */
  function draw(canvas, width, height, scale) {
    canvas.width = Math.max(1, Math.round(width * scale));
    canvas.height = Math.max(1, Math.round(height * scale));
    const c = canvas.getContext('2d');
    c.scale(scale, scale);
    c.fillStyle = '#fff'; c.fillRect(0, 0, width, height);
    c.fillStyle = '#12343b'; c.fillRect(0, 0, width, 56);
    c.fillStyle = '#fff'; c.font = '600 17px Georgia'; c.fillText('Zielona Szklarnia', 20, 34);
    c.fillStyle = '#e8efe9'; c.fillRect(0, 56, width, 120);
    c.fillStyle = '#12343b'; c.font = '700 24px Georgia'; c.fillText('Rośliny, które lubią cień', 20, 112, width - 40);
    c.font = '14px Segoe UI'; c.fillText('Wysyłka w 24 godziny, od 99 zł bez opłat', 20, 140, width - 40);
    const columns = Math.max(1, Math.floor((width - 20) / 170));
    const cell = (width - 20) / columns;
    ['Paproć nefrolepis', 'Zamiokulkas', 'Skrzydłokwiat', 'Bluszcz', 'Kalatea', 'Filodendron', 'Monstera', 'Sansewieria', 'Fikus', 'Begonia', 'Pilea', 'Aglaonema'].forEach((name, i) => {
      const x = 20 + (i % columns) * cell;
      const y = 200 + Math.floor(i / columns) * 200;
      c.fillStyle = ['#cfe0d2', '#dfe6cf', '#d3e2e4', '#e6dccb'][i % 4]; c.fillRect(x, y, cell - 20, 120);
      c.fillStyle = '#5c8a64'; c.beginPath(); c.ellipse(x + (cell - 20) / 2, y + 66, 26, 40, i * 0.5, 0, 7); c.fill();
      c.fillStyle = '#222'; c.font = '14px Segoe UI'; c.fillText(name, x, y + 142, cell - 20);
      c.fillStyle = '#12343b'; c.font = '600 14px Segoe UI'; c.fillText(39 + 7 * i + ' zł', x, y + 162);
    });
  }

  const native = document.createElement('canvas');
  Object.assign(native.style, { position: 'fixed', zIndex: 2147483647, pointerEvents: 'none', display: 'none' });
  const settle = ({ rect, scale, radius, holes }) => {
    fake.page = rect && { ...rect, holes };
    native.style.display = rect ? 'block' : 'none';
    if (!rect) return;
    if (!native.isConnected) document.documentElement.append(native);
    if (native.dataset.size !== [rect.width, rect.height, scale].join()) { draw(native, rect.width, rect.height, scale); native.dataset.size = [rect.width, rect.height, scale].join(); }
    Object.assign(native.style, { left: rect.x + 'px', top: rect.y + 'px', width: rect.width + 'px', height: rect.height + 'px', borderRadius: radius + 'px' });
    const box = ({ x, y, width, height }) => 'M' + x + ' ' + y + 'h' + width + 'v' + height + 'h' + -width + 'z';
    native.style.clipPath = holes.length ? 'path(evenodd, "' + box({ x: 0, y: 0, width: rect.width, height: rect.height }) + holes.map(box).join('') + '")' : 'none';
  };

  fake.show = (next, log) => { view = { canGoBack: true, canGoForward: false, isStopped: false, holder: 'nobody', ...view, ...next }; if (log) steps = log; say('browser:changed', view); };
  const browser = {
    view: async (id) => (view?.threadId === id ? view : null),
    open: async (threadId, url, isNew) => {
      const tabs = view?.threadId === threadId ? view.tabs : [];
      const id = isNew || !tabs.length ? Math.max(0, ...tabs.map((tab) => tab.id)) + 1 : view.current;
      const tab = { id, url, title: 'Zielona Szklarnia', isLoading: false, isSecure: url.startsWith('https:') };
      fake.show({ threadId, current: id, tabs: tabs.some((one) => one.id === id) ? tabs.map((one) => (one.id === id ? tab : one)) : [...tabs, tab] });
      return view;
    },
    go: async () => undefined,
    tab: async (_, id, what) => { const tabs = what === 'close' ? view.tabs.filter((tab) => tab.id !== id) : view.tabs; fake.show({ tabs, current: what === 'show' ? id : tabs.at(-1)?.id ?? 0 }); },
    place: (place) => { fake.places.push(place); setTimeout(() => settle(place), late); },
    focus: () => undefined, shortcuts: () => undefined,
    still: async () => {
      const { page } = fake;
      if (!page) return null;
      await new Promise((done) => setTimeout(done, fake.stillMs));
      const canvas = document.createElement('canvas');
      draw(canvas, page.width, page.height, devicePixelRatio);
      const blob = await new Promise((done) => canvas.toBlob(done, 'image/jpeg', 0.9));
      return { jpeg: new Uint8Array(await blob.arrayBuffer()) };
    },
    take: async () => fake.show({ holder: 'user' }), giveBack: async () => fake.show({ holder: 'agent' }), stop: async () => fake.show({ holder: 'nobody', isStopped: true }),
    close: async () => fake.show({ tabs: [], current: 0, holder: 'nobody', isStopped: false }), steps: async () => steps, clear: async () => undefined,
  };
  for (const name of Object.keys(browser)) { const run = browser[name]; browser[name] = (...args) => { if (name !== 'place') fake.asked.push([name, ...args]); return run(...args); }; }

  let real;
  Object.defineProperty(window, 'mc', {
    configurable: true, get: () => real,
    set: (mc) => {
      real = Object.create(mc, {
        browser: { value: browser },
        features: { value: async () => ({ ...await mc.features(), agentBrowser: true }) },
        on: { value: (channel, cb) => { if (!channel.startsWith('browser:')) return mc.on(channel, cb); (heard[channel] ??= []).push(cb); return () => { heard[channel] = heard[channel].filter((one) => one !== cb); }; } },
      });
    },
  });

  /** What somebody in front of the window sees, frame by frame, from \`start\` to \`stop\`. */
  let isWatching = false;
  fake.watch = () => {
    fake.frames = [];
    isWatching = true;
    const step = (at) => {
      if (!isWatching) return;
      const place = document.querySelector('[data-testid="browser-page"]')?.getBoundingClientRect();
      const still = document.querySelector('[data-testid="browser-still"]');
      const { page } = fake;
      const isThere = !!place && place.width > 0;
      const floats = [...document.querySelectorAll('[role="menu"], [role="dialog"]')].filter((el) => el.checkVisibility({ opacityProperty: true })).map((el) => el.getBoundingClientRect());
      const hidden = page ? Math.max(0, ...floats.map((box) => {
        // Points of the floating box that the page paints over.
        let count = 0;
        for (let i = 1; i < 6; i++) for (let j = 1; j < 6; j++) {
          const x = box.x + box.width * i / 6 - page.x; const y = box.y + box.height * j / 6 - page.y;
          if (x > 0 && y > 0 && x < page.width && y < page.height && !page.holes.some((h) => x >= h.x && x <= h.x + h.width && y >= h.y && y <= h.y + h.height)) count++;
        }
        return count;
      })) : 0;
      fake.frames.push({
        at,
        off: page && isThere ? Math.max(Math.abs(page.x - place.x), Math.abs(page.y - place.y), Math.abs(page.x + page.width - place.right), Math.abs(page.y + page.height - place.bottom)) : page ? 9999 : 0,
        isEmpty: isThere && !page && (!still || still.hidden), isLive: !!page, hidden,
      });
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  };
  fake.stop = () => { isWatching = false; return fake.frames; };
})})()`;
