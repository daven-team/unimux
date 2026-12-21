// The design tokens of theme/tokens.css: every colour token as a named swatch, the type scale, radii, spacing, control
// heights and shadows. Read from the stylesheet itself, so a token added there shows up here without an edit.
import tokensCss from '../../../theme/tokens.css?raw';
import type { GallerySection } from '../types';

/** `--name: value` pairs of the `:root` blocks, in file order, comments stripped. */
export function parseTokenList(css: string): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  const clean = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const block of clean.matchAll(/:root\s*\{([^}]*)\}/g)) {
    for (const decl of block[1].matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out.push([decl[1], decl[2].trim()]);
  }
  return out;
}

const TOKENS = parseTokenList(tokensCss);
const VALUES = new Map(TOKENS);

/** The value with every `var(--x)` replaced (unknown names and cycles stay as they are). */
function resolved(value: string, depth = 0): string {
  if (depth > 8) return value;
  return value.replace(/var\(\s*(--[\w-]+)\s*\)/g, (whole, ref: string) => {
    const next = VALUES.get(ref);
    return next === undefined ? whole : resolved(next, depth + 1);
  });
}

const isColour = (value: string) => /^(#[0-9a-f]{3,8}|rgba?\(|hsla?\()/i.test(resolved(value));
const named = (prefix: string) => TOKENS.filter(([name]) => name.startsWith(prefix));

const COLOURS = TOKENS.filter(([, value]) => isColour(value));
const TYPE_SCALE = TOKENS.filter(([name, value]) => name.startsWith('--text-') && /^\d+px$/.test(value));
const RADII = named('--radius-');
const SPACES = named('--space-');
const CONTROLS = named('--control-h-');
const SHADOWS = TOKENS.filter(([name]) => name.startsWith('--shadow-') || name === '--focus-ring');

function TokenText({ name, value }: { name: string; value: string }) {
  return (
    <span className="ui-gallery-swatch-text">
      <code className="ui-gallery-token-name">{name}</code>
      <span className="ui-gallery-value">{value}</span>
    </span>
  );
}

function Tokens() {
  return (
    <>
      <h3 className="ui-gallery-group-title">Colours</h3>
      <ul className="ui-gallery-swatches" data-gallery-group="colours">
        {COLOURS.map(([name, value]) => (
          <li key={name} className="ui-gallery-swatch-item">
            <span className="ui-gallery-swatch" style={{ background: `var(${name})` }} />
            <TokenText name={name} value={value} />
          </li>
        ))}
      </ul>
      <h3 className="ui-gallery-group-title">Type scale</h3>
      <ul className="ui-gallery-row" data-gallery-group="type">
        {TYPE_SCALE.map(([name, value]) => (
          <li key={name} className="ui-gallery-sample">
            <p className="ui-gallery-type-sample" style={{ fontSize: `var(${name})` }}>Agents at work</p>
            <TokenText name={name} value={value} />
          </li>
        ))}
      </ul>
      <h3 className="ui-gallery-group-title">Radii</h3>
      <ul className="ui-gallery-row" data-gallery-group="radii">
        {RADII.map(([name, value]) => (
          <li key={name} className="ui-gallery-sample">
            <span className="ui-gallery-radius-box" style={{ borderRadius: `var(${name})` }} />
            <TokenText name={name} value={value} />
          </li>
        ))}
      </ul>
      <h3 className="ui-gallery-group-title">Spacing</h3>
      <ul className="ui-gallery-row" data-gallery-group="spacing">
        {SPACES.map(([name, value]) => (
          <li key={name} className="ui-gallery-sample">
            <span className="ui-gallery-space-bar" style={{ width: `var(${name})` }} />
            <TokenText name={name} value={value} />
          </li>
        ))}
      </ul>
      <h3 className="ui-gallery-group-title">Control heights</h3>
      <ul className="ui-gallery-row" data-gallery-group="controls">
        {CONTROLS.map(([name, value]) => (
          <li key={name} className="ui-gallery-sample">
            <span className="ui-gallery-control-box" style={{ height: `var(${name})` }} />
            <TokenText name={name} value={value} />
          </li>
        ))}
      </ul>
      <h3 className="ui-gallery-group-title">Shadows</h3>
      <ul className="ui-gallery-row" data-gallery-group="shadows">
        {SHADOWS.map(([name, value]) => (
          <li key={name} className="ui-gallery-sample">
            <span className="ui-gallery-shadow-box" style={{ boxShadow: `var(${name})` }} />
            <TokenText name={name} value={value} />
          </li>
        ))}
      </ul>
    </>
  );
}

export const section: GallerySection = { id: 'tokens', title: 'Tokens', render: () => <Tokens /> };
