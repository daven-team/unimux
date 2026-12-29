# The look of unimux

One quiet, neutral look in a dark and a light theme: grey surfaces, thin lines, a black (in dark: white) main button, colour only
where it says something. The model is shadcn/ui neutral; the parts are our own. The theme follows the system
(`prefers-color-scheme`), and there is no second switch in the code.

- Tokens: `src/renderer/src/theme/tokens.css`. `:root` has the structure and the dark theme, one media query the light one.
  Never a colour, size or radius by value. Code that counts with a height reads `theme/sizes.gen.ts` (`node scripts/gen-tokens.mjs`).
- Parts: `src/renderer/src/ui`. Pieces of whole views are imported from their own file, the rest from `ui/index.ts`.
- See them all: the gallery (`npm run build:check`, then `node scripts/capture-gallery.mjs --theme light`, and `--theme dark`).

## Which part for what

| You need | Take | Notes |
|---|---|---|
| The one thing the screen is for | `Button variant="primary"` | One in a view. A page beside "New agent" has secondary ones |
| Any other action | `Button` (secondary), `variant="ghost"` in heads and beside a primary | `link` only inside a sentence |
| Something that destroys | `Button variant="danger"`, asked through `useConfirm` | Never as the first focus |
| An action with an icon only | `IconButton` | A ghost square with a `label`. `secondary` only on a picture |
| Text, a number, a search | `Input`, `Textarea`, `NumberField`, `SearchField` in a `Field` | `Field` has the label, the hint and the error |
| One of many | `Select` | |
| One of two to four, all in sight | `SegmentedControl` | |
| A row of a form that opens a choice of its own | `Button field` | The model, the permissions: the edges of a `Select` |
| One of a few that need a sentence each | `Radio` | |
| Rows with a number: answers to a question of an agent, first steps | `ChoiceList` | `mode`: `one` and `many` pick, `act` does it at once. A sentence to click elsewhere is an `ExampleList` |
| On or off, at once | `Switch` | |
| On or off, sent with a form | `Checkbox` | |
| A value on a scale | `Slider` | `shown` is the value as text |
| A colour | `Swatches` | `onClear` offers no colour too |
| A list under a field | `Suggest` | The field keeps the focus and has `role="combobox"` |
| Views of one place | `SegmentedControl tabs` | Grey track, raised segment, an optional `badge`; `fill`: as wide as its list |
| Open things (files, grids, pages) | `WindowTabs` | Any number; the row scrolls. There is no third kind of tabs |
| A list | `PanelList` with `Item` | `density`: `line`, `two` (beside a face), `sub` (a row under a row), `setting`. One row is filled: what is open; the row it belongs to has `aria-current`. A row that a click does nothing on has no fill under the pointer |
| A tree, rows of data | `TreeRow` | `selected` fills it; `aria-current` (open beside the list) makes the name stronger, without a fill |
| Rows a virtual list positions itself | the class `ui-row` | It has the hover, chosen and focus looks and no height |
| The name of a group | `SectionLabel` | |
| The head of a panel, of the work, of a page | `PanelHeader`, `WorkHead`, `PageFrame` | One of each in its place, never a line under it. `PanelHeader` takes a way back (`lead`) and words after the name (`extra`) |
| A box of facts or settings | `Card` | One line, radius 12, no shadow, never a card in a card. Own markup takes the class `ui-card`: in light only the line shows it |
| Code, a command, raw output | `CodeBox` | `onPage` where it stands on the page itself |
| What scrolls between a title and buttons | the class `ui-scroll-edges` | A line where there is more |
| Nothing here yet | `EmptyState`, on a page `PageFrame state` | A title, one sentence, one button |
| Something failed | `Problem` | What happened, the way out, the raw text behind "Details" |
| A note in the flow | `Callout` | |
| Something happened just now | `toast` | |
| How much of something is used | `Meter` | `pace` marks a point on it. In a small round place `Ring` (what is left, around a provider mark) or `UsedRing` (what is used, in the place of an icon) |
| A state or a count | `Badge` | `solid`: a number over an icon |
| Something chosen that can be taken off | `Chip` | |
| Over the page | `Dialog`, `Popover`, `Menu`, `Tooltip`, `HoverCard` | They bring Esc, the focus and the layer. In a `Popover` the class `ui-popover__line` stands between what it says and its rows |
| Waiting | `Skeleton` for what comes, `Spinner` for what runs | |

## Sizes

- Controls: `sm` 28, `md` 32 (the default), `lg` 36; `IconButton size="xs"` 22 only inside a row of data or a tab, `Button size="xs"` 22 only in the status bar. Compact makes them 24, 28, 32.
- Text: 12 is the smallest, 11 only for counts in badges. Tools 13, chat and settings rows 14, the title of a page 20.
- Rows: data 26, two lines 48, two lines beside a face 56, a setting 52. Heads 36, the head of a cell 34, a tab strip 34.
- Radius: 8 for controls and rows, 12 for cards and floating things.

## Colour

- Chosen is grey (`--surface-selected`), the chosen segment is raised (`--surface-raised`). Never blue.
- Blue is for links, "needs you", unread, running work, information and the place where something may be dropped.
- Green, amber and red are states. A brand or a user's colour marks its own thing and never fills a surface.
- On a filled row the quiet words and the focus line are `--text-secondary`, or they could not be read. `.ui-row` does it.
- The side that the keys act on has a line around it, not only a stronger grey (the two sides of SFTP).
- Over a picture: `--veil` with `--text-on-veil`, the same in both themes. Dock, island and small chat stand on `--surface-desk`.
- Focus is one line and a soft ring (`--focus-line`, `--focus-ring`), the same everywhere.

## Motion

100 to 200 ms, on opacity and transform. Off with reduced motion, stopped in a hidden window.

## What a screen must not do

1. Restyle a part from outside: no height, padding, font, line, fill or colour on a `.ui-*` class. Place it (margin, flex, grid), or
   give the part a prop.
2. Draw its own row, tab, list, code box, head or empty state.
3. Set a stripe at the side of a card, a gradient, a glow, a blur, a shadow on something that does not float.
4. Set a text outside `tr()`, or a control without a name for a screen reader.
5. Work only wide or only with a mouse: 800 x 500, the longest language and the keyboard come with it.

## What holds it

`node scripts/ui-check.mjs` (and `test/ui-check.test.ts`) counts, per file, raw values and hand-made looks against
`scripts/ui-check-budget.json`. A budget only goes down (`--write`) and a new file starts at zero.

| Counter | Counts |
|---|---|
| `uiOverride` | rules outside `ui/` that restyle a `.ui-*` class |
| `accentFill` | `--accent-soft` as a fill outside `ui/`, but for drop targets |
| `ownLine` | 1px lines outside `ui/` |
| `ownRow` | hover fills outside `ui/` |
| `cardNoEdge` | the card surface without its line (right for cells and editors) |
| `themeOnly` | black or white by value outside `theme/` |

What stands in the budget today is the way that is left, not a licence. `test/no-card-stripes.test.ts`, `test/tokens.test.ts` and the
axe test over the gallery hold the rest.
