// What is read from a page and done in it. It runs in a world of its own in each document: the scripts of the page share the
// elements with it and nothing else, so they can neither call nor change it. One call is one task: between a check in it and what
// follows no script of the page runs, except where it hears an event.
//
// An element is meant by its number, which means one node of this document for as long as it stands there. A form gives the
// fields in it away under its own names (`<input name="action">`), so everything is read off the prototypes (`read`, `run`).
(() => {
  'use strict';
  const NODES = 40000;
  const TIME = 1500;
  const LINES = 6000;
  const LONGEST = 400;
  const FIELDS = 'input, textarea, select, [contenteditable]';

  const read = (of, name) => {
    for (let at = Object.getPrototypeOf(of); at; at = Object.getPrototypeOf(at)) {
      const own = Object.getOwnPropertyDescriptor(at, name);
      if (own) return own.get ? own.get.call(of) : own.value;
    }
    return undefined;
  };
  const run = (of, name, ...args) => read(of, name).apply(of, args);
  const write = (of, name, value) => {
    for (let at = Object.getPrototypeOf(of); at; at = Object.getPrototypeOf(at)) {
      const own = Object.getOwnPropertyDescriptor(at, name);
      if (own) return own.set.call(of, value);
    }
    return undefined;
  };
  const attribute = (el, name) => run(el, 'getAttribute', name);
  const tag = (el) => read(el, 'localName');
  const isElement = (node) => read(node, 'nodeType') === 1;
  const isText = (node) => read(node, 'nodeType') === 3;
  const tidy = (text) => String(text ?? '').replace(/\s+/g, ' ').trim();
  const cut = (text, most = LONGEST) => (text.length > most ? `${text.slice(0, most)}…` : text);

  // Numbers and the elements they mean.
  const numbers = new WeakMap();
  const elements = new Map();
  /** The shadow roots that a page keeps to itself, by the element that has them. */
  const hidden = new WeakMap();
  const roots = new Set();
  const secrets = new WeakSet();

  const watch = (root) => {
    if (roots.has(root)) return;
    roots.add(root);
    // A password that is shown is a text field now.
    new MutationObserver((changes) => {
      for (const { target, oldValue } of changes) if (/password|one-time-code|cc-/i.test(oldValue ?? '')) secrets.add(target);
    }).observe(root, { subtree: true, attributes: true, attributeFilter: ['type', 'autocomplete'], attributeOldValue: true });
    // On a page without an end the rest is looked at when it is read.
    const until = performance.now() + TIME / 3;
    for (const field of run(root, 'querySelectorAll', 'input')) { if (performance.now() > until) break; isSecret(field); }
  };

  const shadowOf = (el) => read(el, 'shadowRoot') ?? hidden.get(el) ?? null;
  const up = (node) => {
    const slot = isElement(node) || isText(node) ? read(node, 'assignedSlot') : null;
    if (slot) return slot;
    const parent = read(node, 'parentNode');
    if (!parent) return null;
    return read(parent, 'nodeType') === 11 ? read(parent, 'host') ?? null : parent;
  };
  const parentElement = (el) => {
    const parent = up(el);
    return parent && isElement(parent) ? parent : null;
  };
  /** What is drawn in it: the shadow in place of the children, what was put in a slot in place of the slot. */
  const inside = (el) => {
    const shadow = shadowOf(el);
    if (shadow) { watch(shadow); return read(shadow, 'childNodes'); }
    if (tag(el) === 'slot') {
      const given = run(el, 'assignedNodes');
      if (given.length) return given;
    }
    return read(el, 'childNodes');
  };
  const contains = (el, node) => {
    for (let at = node; at; at = up(at)) if (at === el) return true;
    return false;
  };

  // What the user may have filled in while they had the page. The agent gets a value only when it knew that very one before.
  const known = new WeakMap();
  const given = new WeakSet();
  const givenTexts = new Set();
  let isAllGiven = false;
  let isLater = false;
  const isFillable = (el) => tag(el) === 'select' || isTextField(el) || isEditor(el) || typeOf(el) === 'file';
  const filled = (el) => {
    if (tag(el) === 'select') return tidy([...read(el, 'selectedOptions')].map((one) => read(one, 'text')).join(', '));
    if (typeOf(el) === 'file') return [...(read(el, 'files') ?? [])].map((file) => file.name).join(', ');
    return isTextField(el) ? String(read(el, 'value')) : tidy(read(el, 'innerText'));
  };
  /** Not as the page came: a browser that fills a form in again leaves the value of its HTML alone. */
  const isChanged = (el) => {
    if (tag(el) !== 'select') return isTextField(el) && String(read(el, 'value')) !== String(read(el, 'defaultValue'));
    const all = [...read(el, 'options')];
    const first = all.some((one) => read(one, 'defaultSelected')) || read(el, 'multiple') ? null : all.find((one) => !read(one, 'disabled'));
    return all.some((one) => read(one, 'selected') !== (read(one, 'defaultSelected') || one === first));
  };
  /** `later`: the user typed in a document that was here before this one. */
  const isBack = (later) => {
    if (later) { isLater = true; return true; }
    const until = performance.now() + TIME;
    for (const root of roots) {
      for (const el of run(root, 'querySelectorAll', FIELDS)) {
        if (performance.now() > until) { isAllGiven = true; return false; }
        if (!isFillable(el)) continue;
        const value = filled(el);
        if (!value || known.get(el) === value) continue;
        given.add(el);
        // The page may show it in another field too.
        if (value.length >= 4) givenTexts.add(value);
      }
    }
    return true;
  };
  const isGiven = (el) => {
    if (!isFillable(el)) return false;
    const value = filled(el);
    return !!value && (given.has(el) || givenTexts.has(value) || (isAllGiven || isLater && isChanged(el)) && known.get(el) !== value);
  };
  /** The agent filled it in itself. */
  const isOwn = (el, isWhole) => {
    known.set(el, filled(el));
    if (isWhole) given.delete(el);
  };
  /** Like `has_card` in snapshot.rs. */
  const hasCard = (text) => (String(text).match(/\d(?:[ \u00a0-]*\d){13,}/g) ?? []).some((run) => {
    const digits = run.replace(/\D/g, '');
    if (digits.length > 19 || !/^[2-6]/.test(digits)) return false;
    return [...digits].reverse().reduce((sum, digit, at) => sum + (at % 2 ? (digit > 4 ? digit * 2 - 9 : digit * 2) : Number(digit)), 0) % 10 === 0;
  });

  const NOT_READ = new Set(['script', 'style', 'noscript', 'template', 'head', 'link', 'meta', 'title', 'param', 'source', 'track', 'datalist', 'option', 'optgroup']);
  const boxOf = (el) => run(el, 'getBoundingClientRect');
  /** Whether somebody in front of the page can see it. What only an agent would read is not for it either. */
  const isSeen = (el, style = getComputedStyle(el)) => {
    if (style.display === 'contents') return true;
    if (!run(el, 'checkVisibility', { opacityProperty: true })) return false;
    const box = boxOf(el);
    return box.right + scrollX > 0 && box.bottom + scrollY > 0;
  };
  const isTiny = (el, style) => {
    const box = boxOf(el);
    return (box.width <= 1 || box.height <= 1) && style.display !== 'contents' && style.overflow !== 'visible' || parseFloat(style.fontSize) < 3
      || /^rect\((0|1)px,? (0|1)px,? (0|1)px,? (0|1)px\)$/.test(style.clip) || /^inset\((50|100)%\)$/.test(style.clipPath);
  };
  const isInk = (style) => !/^rgba\(.*, 0\)$/.test(style.webkitTextFillColor || style.color);

  const typeOf = (el) => (tag(el) === 'input' ? read(el, 'type') : '');
  const BUTTONS = new Set(['button', 'submit', 'reset', 'image']);
  const SET = new Set(['date', 'time', 'month', 'week', 'datetime-local', 'color', 'range']);
  const isButton = (el) => tag(el) === 'button' || (tag(el) === 'input' && BUTTONS.has(read(el, 'type')));
  const isEditor = (el) => read(el, 'isContentEditable') === true && read(parentElement(el) ?? el, 'isContentEditable') !== true || (attribute(el, 'contenteditable') ?? 'false') !== 'false' && read(el, 'isContentEditable') === true;
  const isTextField = (el) => tag(el) === 'textarea' || (tag(el) === 'input' && !BUTTONS.has(read(el, 'type')) && !['checkbox', 'radio', 'file', 'hidden'].includes(read(el, 'type')));
  const labelled = (el) => (tag(el) === 'label' ? read(el, 'control') : null);

  const ROLES = {
    button: 'button', link: 'link', checkbox: 'checkbox', radio: 'radio', switch: 'checkbox', tab: 'tab', menuitem: 'button', menuitemcheckbox: 'checkbox', menuitemradio: 'radio',
    option: 'option', combobox: 'list', textbox: 'textbox', searchbox: 'textbox', slider: 'slider', spinbutton: 'textbox', treeitem: 'item', gridcell: 'item',
  };
  /** What an agent can use, by what it is; null: nothing. `isSure`: it is one by itself and not only because it looks like it. */
  const kindOf = (el, style, above) => {
    const name = tag(el);
    if (name === 'a' && run(el, 'hasAttribute', 'href')) return 'link';
    if (isButton(el) || name === 'summary') return 'button';
    if (name === 'select') return 'list';
    if (name === 'input') {
      const type = read(el, 'type');
      if (type === 'hidden') return null;
      return type === 'checkbox' || type === 'radio' ? type : type === 'file' ? 'file' : 'textbox';
    }
    if (name === 'textarea' || isEditor(el)) return 'textbox';
    // The box itself is drawn by the label then.
    if (name === 'label') {
      const control = labelled(el);
      return control && ['checkbox', 'radio', 'file'].includes(typeOf(control)) && !isSeen(control) ? typeOf(control) : null;
    }
    const role = ROLES[tidy(attribute(el, 'role')).split(' ')[0].toLowerCase()];
    if (role) return role;
    if (run(el, 'hasAttribute', 'onclick') || Number(attribute(el, 'tabindex') ?? -1) >= 0) return 'item';
    return style && above && style.cursor === 'pointer' && above.cursor !== 'pointer' ? 'item' : null;
  };
  const OWN = new Set(['a', 'button', 'input', 'select', 'textarea', 'label', 'summary']);

  const TOKENS = /(^|\s)(current-password|new-password|one-time-code|cc-[a-z-]+)(\s|$)/i;
  const NAMES = /pass ?(word|wd|code|phrase)|\bpwd\b|\bpin\b|\bcvv2?\b|\bcvc2?\b|\bcsc\b|\botp\b|\b[2m]fa\b|\btotp\b|one ?time|security ?code|verif\w* ?code|auth\w* ?code|card ?(number|num|no)\b|cc ?(number|num|exp)\b|credit ?card|seed ?phrase|recovery ?(key|code|phrase)|secret ?key|hasł|haseł|\bkod(u)? (z )?(sms|weryf|jednoraz|zabezp|aplikac)|numer karty|passwor|kennwort|sicherheitscode|kartennummer|contraseñ|código de (verif|segur)|mot de passe|code de (vérif|sécur)|senha|palavra ?passe|\d.?digit code|\bsms\b|\btan\b|\bdigit ?\d|\d(st|nd|rd|th) digit|cyfra ?\d|ziffer ?\d|dígito ?\d|chiffre ?\d|kod (potwierdz|autoryz|dostęp)|(bestätigungs|zugangs|einmal)code|código de (acc?es|confirm)|code (d.accès|de confirm)/i;
  /** The whole name of a field, and no word of whose code it is. */
  const CODE = /^((the|enter|your|twój|wpisz) )*(code|kod|código|codigo)$/i;
  const words = (text) => tidy(text).replace(/([a-ząćęłńóśźż])([A-Z])/g, '$1 $2').replace(/[_\-.:[\]]+/g, ' ');
  const labelsOf = (el) => {
    const labels = read(el, 'labels');
    // A field may lie in its own label: what is in the field is no part of its name.
    const inside = (label) => [...run(label, 'querySelectorAll', 'select, textarea, button')].map((one) => read(one, 'innerText')).filter(Boolean);
    const without = (label) => inside(label).reduce((text, field) => text.replace(field, () => ' '), read(label, 'innerText') ?? '');
    return labels ? [...labels].map((label) => tidy(without(label))).filter(Boolean).join(' ') : '';
  };
  const byIds = (el, ids) => {
    const root = run(el, 'getRootNode');
    const find = read(root, 'getElementById');
    return tidy(tidy(ids).split(' ').filter(Boolean).slice(0, 5).map((id) => find?.call(root, id)).filter(Boolean).map((one) => read(one, 'innerText') ?? read(one, 'textContent')).join(' '));
  };
  const isNumeric = (el) => ['numeric', 'decimal'].includes(attribute(el, 'inputmode')) || ['tel', 'number'].includes(typeOf(el)) || /^[4-8]$/.test(attribute(el, 'maxlength') ?? '');
  /** A password, a code or a card, by what the page says of the field now or ever said. */
  function isSecret(el) {
    if (secrets.has(el)) return true;
    const name = tag(el);
    if (name !== 'input' && name !== 'textarea' && name !== 'select' && !isEditor(el)) return false;
    const type = typeOf(el);
    if (['checkbox', 'radio', 'file', 'hidden', 'range', 'color'].includes(type) || BUTTONS.has(type)) return false;
    const described = ['name', 'id', 'placeholder', 'aria-label', 'title', 'data-testid'].map((one) => words(attribute(el, one)));
    const isOne = type === 'password' || TOKENS.test(attribute(el, 'autocomplete') ?? '')
      || !['none', '', undefined].includes(getComputedStyle(el).webkitTextSecurity)
      || [...described, words(labelsOf(el)), words(byIds(el, attribute(el, 'aria-labelledby')))].some((text) => NAMES.test(text) || CODE.test(text) && isNumeric(el))
      || isDigitOfCode(el);
    if (isOne) secrets.add(el);
    return isOne;
  }
  const CARD = /\bcvv2?\b|\bcvc2?\b|\bcsc\b|card|\bcc\b|karty|karten|numer karty/i;
  /** Whether somebody signs in here: a field for a name to sign in with, a password or a code, and none for a card. */
  const asks = () => {
    for (const root of roots) {
      let left = 300;
      for (const el of run(root, 'querySelectorAll', 'input')) {
        left -= 1;
        if (left < 0) break;
        const token = attribute(el, 'autocomplete') ?? '';
        const isOne = /(^|\s)(username|webauthn)(\s|$)/i.test(token)
          || isSecret(el) && !/(^|\s)cc-/i.test(token) && ![...['name', 'id', 'placeholder', 'aria-label'].map((one) => words(attribute(el, one))), words(labelsOf(el))].some((text) => CARD.test(text));
        if (isOne && isSeen(el)) return true;
      }
    }
    return false;
  };
  /** One box for each digit. */
  function isDigitOfCode(el) {
    if (tag(el) !== 'input' || attribute(el, 'maxlength') !== '1') return false;
    let around = parentElement(el);
    for (let i = 0; i < 3 && around; i += 1, around = parentElement(around)) {
      if (run(around, 'querySelectorAll', 'input[maxlength="1"]').length >= 4) return true;
    }
    return false;
  }

  /** As the user reads it: what is drawn comes before what is only said about it. */
  const nameOf = (el) => {
    const name = tag(el);
    const isField = name === 'select' || isTextField(el) || isEditor(el) || ['checkbox', 'radio', 'file'].includes(typeOf(el));
    const pictures = () => tidy([...run(el, 'querySelectorAll', 'img[alt], svg title')].map((one) => (tag(one) === 'img' ? attribute(one, 'alt') : read(one, 'textContent'))).join(' '));
    const tries = isField
      ? [() => labelsOf(el), () => byIds(el, attribute(el, 'aria-labelledby')), () => attribute(el, 'aria-label'), () => attribute(el, 'placeholder'), () => attribute(el, 'title'), () => attribute(el, 'name')]
      : [() => (name === 'input' ? (typeOf(el) === 'image' ? attribute(el, 'alt') : read(el, 'value') || { submit: 'Submit', reset: 'Reset' }[typeOf(el)]) : read(el, 'innerText')), pictures,
        () => byIds(el, attribute(el, 'aria-labelledby')), () => attribute(el, 'aria-label'), () => attribute(el, 'title')];
    for (const one of tries) {
      const found = tidy(one());
      if (found) return cut(found);
    }
    return '';
  };
  const valueOf = (el, kind) => {
    if (kind === 'list' && tag(el) === 'select') return tidy([...read(el, 'selectedOptions')].map((one) => read(one, 'text')).join(', '));
    if (kind === 'textbox') return isTextField(el) ? String(read(el, 'value')) : tidy(read(el, 'innerText'));
    if (kind === 'file') return [...(read(labelled(el) ?? el, 'files') ?? [])].map((file) => file.name).join(', ');
    if (kind === 'slider') return attribute(el, 'aria-valuetext') ?? attribute(el, 'aria-valuenow');
    return null;
  };
  const isOff = (el) => run(labelled(el) ?? el, 'matches', ':disabled') || attribute(el, 'aria-disabled') === 'true';
  const marksOf = (el, kind) => {
    const marks = [];
    const box = labelled(el) ?? el;
    if (kind === 'checkbox' || kind === 'radio') {
      const said = attribute(el, 'aria-checked');
      marks.push(typeOf(box) ? (read(box, 'indeterminate') ? 'mixed' : read(box, 'checked') ? 'on' : 'off') : said === 'mixed' ? 'mixed' : said === 'true' ? 'on' : 'off');
    }
    if (kind !== 'checkbox' && attribute(el, 'aria-pressed') === 'true') marks.push('on');
    if (attribute(el, 'aria-selected') === 'true') marks.push('chosen');
    const open = attribute(el, 'aria-expanded') ?? (tag(el) === 'summary' ? String(read(parentElement(el) ?? el, 'open') === true) : null);
    if (open === 'true') marks.push('open');
    if (open === 'false') marks.push('closed');
    if (isOff(el)) marks.push('disabled');
    return marks;
  };

  const one = (number) => {
    const el = elements.get(number)?.deref();
    return el && read(el, 'isConnected') ? el : null;
  };
  /** `next`: the first number that was never given in this chat. */
  let next = 1;
  const numberOf = (el) => {
    const known = numbers.get(el);
    if (known) return known;
    numbers.set(el, next);
    elements.set(next, new WeakRef(el));
    next += 1;
    return next - 1;
  };

  const look = () => {
    const until = performance.now() + TIME;
    const lines = [];
    let left = NODES;
    let isCut = false;
    let text = '';
    let at = null;
    const add = (kind, name, el, more = {}) => {
      if (lines.length >= LINES) { isCut = true; return; }
      const box = boxOf(el);
      lines.push({ kind, name, top: Math.round(box.top), bottom: Math.round(box.bottom), ...more });
    };
    let heading = 0;
    const flush = () => {
      const said = tidy(text).replace(/^[| ]+|[| ]+$/g, '');
      if (said && at) {
        // Long texts in parts, so that a part of the page has room for each.
        for (let i = 0; i < said.length; i += 1000) add(heading ? 'heading' : 'text', said.slice(i, i + 1000), at);
      }
      text = '';
      at = null;
    };
    const visit = (node, style) => {
      left -= 1;
      if (left <= 0 || lines.length >= LINES || (left % 256 === 0 && performance.now() > until)) { left = 0; isCut = true; return; }
      if (isText(node)) {
        if (style.visibility === 'visible' && isInk(style)) {
          const said = read(node, 'data');
          if (said.trim()) at ??= parentElement(node);
          text += said;
        }
        return;
      }
      if (!isElement(node)) return;
      const name = tag(node);
      if (NOT_READ.has(name)) return;
      const own = getComputedStyle(node);
      if (own.display === 'none' || !isSeen(node, own)) return;
      const kind = kindOf(node, own, style);
      if (isTiny(node, own) && !kind) return;
      if (name === 'br') { flush(); return; }
      if (kind && own.visibility === 'visible') {
        flush();
        const box = labelled(node) ?? node;
        const isUsers = isGiven(box);
        const isHidden = isSecret(node) || isFillable(box) && hasCard(filled(box));
        const value = isHidden || isUsers ? null : valueOf(node, kind);
        if (value !== null && isFillable(box)) known.set(box, filled(box));
        const options = kind === 'list' && tag(node) === 'select' && !isHidden ? [...read(node, 'options')].slice(0, 40).map((option) => cut(tidy(read(option, 'text')), 60)) : undefined;
        add(kind, nameOf(node), node, { number: numberOf(node), value: value == null ? undefined : cut(value), marks: marksOf(node, kind), isSecret: isHidden || undefined, isGiven: isUsers || undefined, options });
        const isBox = kind === 'item' || !OWN.has(name) && !isEditor(node);
        // What is in a box that only looks like a button may be more than one thing.
        const isWhole = !isBox || !run(node, 'querySelector', 'a[href], button, input, select, textarea, [role], [tabindex], [onclick]') && tidy(read(node, 'innerText')).length <= LONGEST;
        if (isWhole) return;
      }
      if (name === 'img' || name === 'svg' && !kind) {
        const said = name === 'img' ? tidy(attribute(node, 'alt')) : '';
        if (said) { flush(); add('image', cut(said), node); }
        return;
      }
      if (['iframe', 'object', 'embed', 'video', 'audio', 'canvas'].includes(name)) return;
      const isInline = own.display.startsWith('inline') || own.display === 'contents' || own.display === 'table-cell';
      const isHeading = /^h[1-6]$/.test(name) || attribute(node, 'role') === 'heading';
      if (!isInline || isHeading) flush();
      if (isHeading) heading += 1;
      for (const child of inside(node)) { visit(child, own); if (left <= 0) break; }
      if (own.display === 'table-cell') text += ' | ';
      if (!isInline || isHeading) flush();
      if (isHeading) heading -= 1;
    };
    const top = read(document, 'documentElement');
    if (top) visit(top, getComputedStyle(top));
    flush();
    return { lines, isCut, height: innerHeight, asks: asks() };
  };

  // What may have a shadow that the page keeps to itself.
  const HOSTS = 'article,aside,blockquote,div,footer,header,main,nav,p,section,span';
  let hosts = [];
  const closedHosts = () => {
    hosts = [];
    const until = performance.now() + TIME;
    let left = NODES;
    for (const root of [...roots]) {
      for (const el of run(root, 'querySelectorAll', '*')) {
        left -= 1;
        if (hosts.length >= 60 || left <= 0 || (left % 256 === 0 && performance.now() > until)) return hosts.length;
        const name = tag(el);
        if (shadowOf(el)) { watch(shadowOf(el)); continue; }
        if (!name.includes('-') && !(read(el, 'childElementCount') === 0 && !tidy(read(el, 'textContent')) && run(el, 'matches', HOSTS))) continue;
        const box = boxOf(el);
        if (box.width > 8 && box.height > 8) hosts.push(el);
      }
    }
    return hosts.length;
  };

  /** The button whose press sends a form, when a press on `el` is one on it. */
  const submitterOf = (el) => {
    for (let at = el, i = 0; at && i < 60; at = parentElement(at), i += 1) {
      const target = labelled(at) ?? at;
      if (isButton(target)) return ['submit', 'image'].includes(read(target, 'type')) && read(target, 'form') ? target : null;
      if (tag(target) === 'a' || target !== at) return null;
    }
    return null;
  };
  const formOf = (el) => read(el, 'form') ?? run(el, 'closest', 'form');
  const goesTo = (form, submitter) => {
    const own = (name) => (submitter ? attribute(submitter, `form${name}`) : null) ?? attribute(form, name) ?? '';
    const base = read(form, 'baseURI');
    let url = read(document, 'URL');
    try { if (own('action').trim()) url = new URL(own('action'), base).href; } catch { url = ''; }
    return { url, method: own('method').toLowerCase() === 'post' ? 'post' : own('method').toLowerCase() === 'dialog' ? 'dialog' : 'get' };
  };
  /** Everything the rules ask about an element, as it is right now. Two that are the same in all of it are the same act. */
  const factsOf = (el) => {
    const target = labelled(el) ?? el;
    const above = parentElement(el);
    const kind = kindOf(el, getComputedStyle(el), above && getComputedStyle(above));
    const submitter = submitterOf(el);
    const form = submitter ? read(submitter, 'form') : isTextField(target) || isEditor(el) || kind ? formOf(target) : null;
    const goes = form ? goesTo(form, submitter) : null;
    return {
      name: nameOf(el), kind, isSecret: isSecret(target), isOff: isOff(el),
      sends: submitter && goes.method !== 'dialog' ? goes : null,
      form: goes,
      isField: isTextField(target) || isEditor(el), hasLines: tag(target) === 'textarea' || isEditor(el),
      isSelect: tag(target) === 'select', isFile: typeOf(target) === 'file', isMany: typeOf(target) === 'file' && read(target, 'multiple'),
      isPicker: typeOf(target) === 'color',
      isDate: ['date', 'time', 'month', 'week', 'datetime-local'].includes(typeOf(target)),
    };
  };
  const linkOf = (el) => {
    for (let at = el; at; at = parentElement(at)) if (tag(at) === 'a') { const href = read(at, 'href'); return typeof href === 'string' ? href : null; }
    return null;
  };
  const facts = (number) => {
    const el = one(number);
    return el && { ...factsOf(el), href: linkOf(el), seal: JSON.stringify(factsOf(el)) };
  };
  const isSame = (el, seal) => JSON.stringify(factsOf(el)) === seal;

  /** Whether a press there is one on `el`, and not on something else that lies in it. */
  const isOn = (el, hit) => {
    if (!hit) return false;
    for (let at = hit; at && at !== el; at = parentElement(at)) if (OWN.has(tag(at)) && !(tag(at) === 'label' && labelled(at) === el)) return false;
    return contains(el, hit) || [...(read(el, 'labels') ?? [])].some((label) => contains(label, hit));
  };
  const hitAt = (x, y) => {
    let hit = run(document, 'elementFromPoint', x, y);
    for (let i = 0; hit && i < 20; i += 1) {
      const shadow = shadowOf(hit);
      const deeper = shadow && run(shadow, 'elementFromPoint', x, y);
      if (!deeper || deeper === hit) break;
      hit = deeper;
    }
    return hit;
  };
  /** Where to press it, in this frame. */
  const point = (number, seal) => {
    const el = one(number);
    if (!el) return { why: 'gone' };
    run(el, 'scrollIntoView', { block: 'center', inline: 'center', behavior: 'instant' });
    if (!isSame(el, seal)) return { why: 'changed' };
    for (const box of [...run(el, 'getClientRects')].slice(0, 5)) {
      const [x1, x2, y1, y2] = [Math.max(box.left, 0), Math.min(box.right, innerWidth), Math.max(box.top, 0), Math.min(box.bottom, innerHeight)];
      if (x2 - x1 < 1 || y2 - y1 < 1) continue;
      for (const [across, down] of [[0.5, 0.5], [0.2, 0.5], [0.8, 0.5], [0.5, 0.2], [0.5, 0.8]]) {
        const [x, y] = [x1 + (x2 - x1) * across, y1 + (y2 - y1) * down];
        if (isOn(el, hitAt(x, y))) return { x, y };
      }
    }
    return { why: 'covered' };
  };
  /** The browser itself says what is pressed right now. */
  const isPressed = (number) => {
    const el = one(number);
    if (!el) return false;
    let deepest = null;
    for (const root of roots) for (const at of run(root, 'querySelectorAll', ':active')) deepest = !deepest || contains(deepest, at) ? at : deepest;
    return !!deepest && isOn(el, deepest);
  };

  const focused = () => {
    let at = read(document, 'activeElement');
    for (let i = 0; at && i < 20; i += 1) {
      const shadow = shadowOf(at);
      const deeper = shadow && read(shadow, 'activeElement');
      if (!deeper) break;
      at = deeper;
    }
    return at;
  };
  const focus = (number, seal) => {
    const el = one(number);
    if (!el) return 'gone';
    if (!isSame(el, seal)) return 'changed';
    const target = labelled(el) ?? el;
    if (focused() !== target) run(target, 'focus');
    if (focused() !== target) return 'covered';
    return isSame(el, seal) ? 'done' : 'changed';
  };
  /** What a key would go to: a number, `frame`, or null for the page itself. */
  const keyboard = (from) => {
    next = Math.max(next, from);
    const el = focused();
    if (!el || el === read(document, 'body') || el === read(document, 'documentElement')) return { next };
    if (tag(el) === 'iframe' || tag(el) === 'frame') return { isFrame: true, next };
    return { number: numberOf(el), next };
  };
  const isAtKeyboard = (number, seal) => {
    const el = one(number);
    return !!el && focused() === (labelled(el) ?? el) && isSame(el, seal);
  };

  const tell = (el, ...events) => { for (const name of events) run(el, 'dispatchEvent', new Event(name, { bubbles: true, composed: true })); };
  const put = (...args) => {
    const done = putIn(...args);
    const el = one(args[0]);
    if (el && done === 'done') isOwn(el, args[3] || tag(el) === 'input' && SET.has(read(el, 'type')));
    return done;
  };
  const putIn = (number, seal, text, isWhole) => {
    const got = focus(number, seal);
    if (got !== 'done') return got;
    const el = one(number);
    if (tag(el) === 'input' && SET.has(read(el, 'type'))) {
      const old = read(el, 'value');
      write(el, 'value', text);
      const now = read(el, 'value');
      // A color that is none becomes black, and a date that is none nothing.
      if (!now || (read(el, 'type') === 'color' && now !== text.trim().toLowerCase())) {
        write(el, 'value', old);
        return 'wrong';
      }
      tell(el, 'input', 'change');
      return 'done';
    }
    const isField = isTextField(el);
    const before = isField ? read(el, 'value') : read(el, 'innerText');
    if (isField) {
      let rest = '';
      if (isWhole) run(el, 'select');
      else {
        // Fields for an address or a number have no place of the cursor.
        try { run(el, 'setSelectionRange', before.length, before.length); } catch { run(el, 'select'); rest = before; }
      }
      const isDone = run(document, 'execCommand', 'insertText', false, rest + text);
      if (isDone && (read(el, 'value') !== before || before === text)) return 'done';
      // The page heard of it, and may have some of it.
      if (!isAtKeyboard(number, seal)) return 'lost';
      write(el, 'value', isWhole ? text : before + text);
      tell(el, 'input', 'change');
      return read(el, 'value') ? 'done' : 'wrong';
    }
    const selection = getSelection();
    run(selection, 'selectAllChildren', el);
    if (!isWhole) run(selection, 'collapseToEnd');
    run(document, 'execCommand', 'insertText', false, text);
    return read(el, 'innerText') !== before || tidy(before) === tidy(text) ? 'done' : 'wrong';
  };
  const choose = (number, seal, wanted) => {
    const el = one(number);
    if (!el) return { why: 'gone' };
    if (!isSame(el, seal)) return { why: 'changed' };
    const all = [...read(el, 'options')].filter((option) => !run(option, 'matches', ':disabled'));
    const said = (option) => tidy(read(option, 'text'));
    const name = tidy(wanted);
    const exact = all.filter((option) => said(option) === name);
    const loose = exact.length ? exact : all.filter((option) => said(option).toLowerCase() === name.toLowerCase());
    if (!loose.length) return { why: 'none', options: all.slice(0, 40).map((option) => cut(said(option), 60)) };
    if (!read(loose[0], 'selected')) {
      write(loose[0], 'selected', true);
      tell(el, 'input', 'change');
    }
    isOwn(el, true);
    return { name: said(loose[0]) };
  };

  const canScroll = (el, across) => {
    const [size, room] = across ? [read(el, 'scrollWidth'), read(el, 'clientWidth')] : [read(el, 'scrollHeight'), read(el, 'clientHeight')];
    const style = getComputedStyle(el);
    return size > room + 1 && (el === read(document, 'scrollingElement') || /auto|scroll|overlay/.test(across ? style.overflowX : style.overflowY));
  };
  const scroll = (number, x, y) => {
    let at = number ? one(number) : hitAt(innerWidth / 2, innerHeight / 2);
    if (number && !at) return 'gone';
    while (at && !canScroll(at, x !== 0)) at = parentElement(at);
    at ??= read(document, 'scrollingElement');
    if (!at) return 'end';
    const place = () => `${read(at, 'scrollLeft')} ${read(at, 'scrollTop')}`;
    const before = place();
    run(at, 'scrollBy', { left: x * read(at, 'clientWidth') * 0.9, top: y * read(at, 'clientHeight') * 0.9, behavior: 'instant' });
    return place() === before ? 'end' : 'done';
  };

  const has = (wanted) => {
    const body = read(document, 'body');
    if (!body) return false;
    const name = tidy(wanted).toLowerCase();
    if (tidy(read(body, 'innerText')).toLowerCase().includes(name)) return true;
    return look().lines.some((line) => `${line.name} ${line.value ?? ''}`.toLowerCase().includes(name));
  };

  // For the time of a picture.
  let covered = [];
  const cover = () => {
    uncover();
    for (const root of roots) {
      for (const el of run(root, 'querySelectorAll', FIELDS)) if (isSecret(el) || isFillable(el) && (isGiven(el) || hasCard(filled(el)))) coverOne(el);
    }
    return covered.length;
  };
  const coverOne = (el) => {
    const style = read(el, 'style');
    covered.push([el, attribute(el, 'style')]);
    for (const [name, value] of [['background', '#000'], ['color', '#000'], ['-webkit-text-fill-color', '#000'], ['text-shadow', 'none'], ['transition', 'none']]) run(style, 'setProperty', name, value, 'important');
    if (tag(el) === 'iframe' || tag(el) === 'frame') run(style, 'setProperty', 'visibility', 'hidden', 'important');
  };
  const uncover = () => {
    for (const [el, before] of covered) { if (before === null) run(el, 'removeAttribute', 'style'); else run(el, 'setAttribute', 'style', before); }
    covered = [];
  };
  const place = (number) => {
    const el = one(number);
    if (!el) return null;
    run(el, 'scrollIntoView', { block: 'center', inline: 'center', behavior: 'instant' });
    const { left, top, width, height } = boxOf(el);
    return { left, top, width, height };
  };

  watch(document);
  return {
    look: (from) => { next = Math.max(next, from); const seen = look(); return { ...seen, next }; },
    facts, point, isPressed, focus, keyboard, isAtKeyboard, hasKeyboard: () => run(document, 'hasFocus'), put, choose, scroll, has, cover, uncover, place, isBack,
    size: () => ({ width: innerWidth, height: innerHeight, pixels: devicePixelRatio, x: scrollX, y: scrollY, whole: read(read(document, 'documentElement'), 'scrollHeight') }),
    drawn: () => new Promise((done) => {
      setTimeout(done, 1000);
      requestAnimationFrame(() => requestAnimationFrame(() => done()));
    }),
    closedHosts, host: (i) => hosts[i], coverOne, element: (number) => { const el = one(number); return el && (labelled(el) ?? el); },
    adopt: (host, root) => { hidden.set(host, root); watch(root); },
  };
})()
