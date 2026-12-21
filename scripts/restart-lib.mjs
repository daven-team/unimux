// The pure core of the restart-with-existing-data harness (scripts/verify-restart-existing-data.mjs, contract 13): the
// placeholders of the seed test/fixtures/state-1.2.8-rich.json and the deep-subset comparison the restart checks use.

/** Placeholders of the seed, written `${PROJECT_A}` in it: the two project folders and the data folder of a scratch run. */
export const PLACEHOLDERS = Object.freeze(['PROJECT_A', 'PROJECT_B', 'DATA']);

const PLACEHOLDER = /\$\{([A-Z_][A-Z0-9_]*)\}/g;

/**
 * Replaces every `${NAME}` of a JSON text with `values[NAME]`, escaped for a JSON string (a Windows path keeps its
 * backslashes). A placeholder without a value throws, so no `${...}` ever reaches a state.json.
 */
export function fillPlaceholders(text, values) {
  return text.replace(PLACEHOLDER, (_, name) => {
    if (!Object.hasOwn(values, name) || typeof values[name] !== 'string') throw new Error(`no value for the placeholder \${${name}}`);
    return JSON.stringify(values[name]).slice(1, -1);
  });
}

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

/**
 * Deep subset: the paths (`projects[0].tabs[1].name`) where a value of `expected` is missing from `actual` or differs there.
 * Objects are compared by key (extra keys of `actual` are fine), arrays by index, numbers and other primitives by value.
 */
export function missingPaths(expected, actual, path = '') {
  const out = [];
  const walk = (want, got, at) => {
    if (Array.isArray(want)) {
      if (!Array.isArray(got)) { out.push(at); return; }
      want.forEach((value, i) => {
        if (i >= got.length) out.push(`${at}[${i}]`);
        else walk(value, got[i], `${at}[${i}]`);
      });
      return;
    }
    if (isObject(want)) {
      if (!isObject(got)) { out.push(at); return; }
      for (const [key, value] of Object.entries(want)) {
        const next = at ? `${at}.${key}` : key;
        if (!Object.hasOwn(got, key)) out.push(next);
        else walk(value, got[key], next);
      }
      return;
    }
    if (!Object.is(want, got) && !(typeof want === 'number' && want === got)) out.push(at);
  };
  walk(expected, actual, path);
  return out;
}
