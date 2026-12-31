# The look of unimux

One quiet, neutral look in a dark and a light theme: grey surfaces, thin lines, a black (in dark: white) main button, colour only
where it says something. The model is shadcn/ui neutral; the parts are our own. The theme follows the system
(`prefers-color-scheme`), and there is no second setting for it. The windows of the app put it on by hand (`theme/flow.ts`), so ask
`theme/theme.ts` in code, never the media query.

- Tokens: `src/renderer/src/theme/tokens.css`. `:root` has the structure and the dark theme, one media query the light one.
  Never a colour, size or radius by value. Code that counts with a height reads `theme/sizes.gen.ts` (`node scripts/gen-tokens.mjs`).
  The compact density is one block at the end of the file; no part asks for the density itself.
- Parts: `src/renderer/src/ui`. Pieces of whole views are imported from their own file, the rest from `ui/index.ts`.
- See them all: the gallery (`npm run build:check`, then `node scripts/capture-gallery.mjs --theme light`, and `--theme dark`).

## Surfaces

Three steps, no fourth:

1. **Ground**, `--surface-chrome`: what frames. Title bar, rail, tool strip, bottom bar, the list of Settings, the side of a dialog.
2. **Sheet**, `--surface-page` = `--surface-sidebar`: what one works on. List, work and right panel are one sheet with a line around it.
3. **Card**, `--surface-card` with a 1px `--border-subtle` line: a group of things on the sheet. Never a card in a card.

A terminal lies on `--surface-terminal`, darker than the sheet around it: a CLI cell with all that covers it, and the terminals in dialogs.

- Corners: 12 for a sheet and a card, 16 for a dialog, 8 for a row and a control. Fully round is only what floats as a pill. Of a sheet
  only the outer corners are round: where two parts of it meet there is a line and no corner.
- Lines: one between two parts of a sheet, one between two rows of a card. Never two side by side, never a line and a gap.

## Which part for what

| You need | Take | Notes |
|---|---|---|
| The one thing the screen is for | `Button variant="primary"` | One in a view. A page beside "New agent" has secondary ones |
| Any other action | `Button` (secondary), `variant="ghost"` in heads and beside a primary | `link` only inside a sentence |
| Something that destroys | `Button variant="danger"`, asked through `useConfirm` | Never as the first focus |
| An action with an icon only | `IconButton` | A ghost square with a `label`. `secondary` only on a picture. `primary` is round: the plus beside the search over a list (`SearchAdd`), one in a view |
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
| A list | `PanelList` with `Item` | `density`: `line`, `two` (beside a face), `sub` (a row under a row), `setting`, `row`, `card` (the next two lines). One row is filled: what is open; the row it belongs to has `aria-current`. A row that a click does nothing on has no fill under the pointer |
| Settings in a narrow panel | `RowCard` with `Item` and `ItemButton density="row"` | One line: icon, name, `value`, arrow. The value is one word or a number, gives way before the name and has a tooltip while it is cut. A row that opens nothing is an `Item` and has no arrow; a switch goes into `actions` with `keepsActions` |
| Things to take, in a grid | `Item density="card"` | A face or an `ItemGlyph`, a name, two lines at most, one button. The whole card is pressed. Columns of at least 300, gaps 8 and 12 |
| A tree, rows of data | `TreeRow` | `selected` fills it; `aria-current` (open beside the list) makes the name stronger, without a fill |
| Rows a virtual list positions itself | the class `ui-row` | It has the hover, chosen and focus looks and no height |
| The name of a group | `SectionLabel` | |
| The head of a panel, of the work, of a page | `PanelHeader`, `WorkHead`, `PageFrame` | One of each in its place, never a line under it. `PanelHeader` takes a way back (`lead`) and words after the name (`extra`). `PageFrame start`: views of the page and their search, which keep their place when the main button changes |
| A box of facts or settings | `Card` | One line, radius 12, no shadow, never a card in a card. Own markup takes the class `ui-card`: in light only the line shows it |
| Code, a command, raw output | `CodeBox` | `onPage` where it stands on the page itself |
| What scrolls between a title and buttons | the class `ui-scroll-edges` | A line where there is more. With `ui-scroll-edges--top` only under the title: the part ends at the edge of its window |
| Nothing here yet | `EmptyState`, on a page `PageFrame state` | A title, one sentence, one button |
| Something failed | `Problem` | What happened, the way out, the raw text behind "Details" |
| A note in the flow | `Callout` | |
| Something happened just now | `toast` | |
| How much of something is used | `Meter` | `pace` marks a point on it. In a small round place `Ring` (what is left, around a provider mark; `inner` adds a second ring with its own tone) or `UsedRing` (what is used, in the place of an icon) |
| A state or a count | `Badge` | `solid`: a number over an icon |
| Something chosen that can be taken off | `Chip` | |
| Over the page | `Dialog`, `Popover`, `Menu`, `Tooltip`, `HoverCard` | They bring Esc, the focus and the layer. In a `Popover` the class `ui-popover__line` stands between what it says and its rows |
| A dialog with a list and what is chosen in it | `Dialog size="xl"` with `side` | The side is a column of 232 on the ground, under the title. The body has no padding and begins with a head that leaves the corner to the X. Under 680 px the side is gone: the body shows a `Select` there |
| Waiting | `Skeleton` for what comes, `Spinner` for what runs | |

## Sizes

- Controls: `sm` 28, `md` 32 (the default), `lg` 36; `IconButton size="xs"` 22 only inside a row of data or a tab, `Button size="xs"` 22 only in the status bar.
- Text: 12 is the smallest, 11 only for counts in badges. Tools 13, chat and settings rows 14, the title of a page 20.
- Rows: data 26, two lines 48, two lines beside a face 56, a row under it 26, a setting 52, a row of a narrow panel 40, a card in a grid 76.
  Heads 36, the head of a cell 34, a tab strip 34.
- Radius: 8 for controls and rows, 12 for sheets, cards and floating things, 16 for a dialog.
- Compact: controls 24, 28, 32; two lines beside a face 44 with a face of 30, a row under it 22, a setting 40, a row of a narrow panel 34, a
  card 64; tab strip 30, head of a cell 28; 13 where 14 stands. Rows of data, heads and feet stay: virtual lists count with them.

## Colour

- Chosen is grey (`--surface-selected`), the chosen segment is raised (`--surface-raised`). Never blue.
- Blue is for links, "needs you", unread, running work, information and the place where something may be dropped.
- `--level-*` is for what is drawn (a ring, a bar), `--status-*` for what is written. Never the other way round.
- Green, amber and red are states. A brand or a user's colour marks its own thing and never fills a surface. One exception: the head and
  the frame of a CLI cell are tinted with its colour (`--cell-tint`, `--cell-line-share`), so cells are told apart from afar.
- On a filled row the quiet words and the focus line are `--text-secondary`, or they could not be read. `.ui-row` does it.
- The side that the keys act on has a line around it, not only a stronger grey (the two sides of SFTP).
- Over a picture: `--veil` with `--text-on-veil`, the same in both themes. Dock, island and small chat stand on `--surface-desk`.
- Focus is one line and a soft ring (`--focus-line`, `--focus-ring`), the same everywhere.

## Motion

100 to 200 ms, on opacity and transform, with `--ease-standard`. Nothing moves by itself, with three exceptions, each with a budget:

- **Faces** of agents: they live while their agent does, and at rest for two minutes after the last hand on the app.
- **The theme**: the new one flows in from the click as a circle, 450 ms.
- **The start**: the logo springs up and flies to its corner; all is over after about 1.2 s.

Reduced motion ends all of it and leaves a still picture that says the same. A hidden window draws nothing. Where the face of a row
moves, no arc turns beside it.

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
