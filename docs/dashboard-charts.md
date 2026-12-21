# Chart text format

unimux draws charts from plain text. The same text works in a chat answer, a Markdown page and a dashboard card, so an agent can write a chart the way it writes a table. The text is a few optional settings followed by ordinary CSV.

The parser lives in `src/shared/chartFormat.ts` and the chart components in `src/renderer/src/ui/charts/`.

## The fence

In Markdown (chat answers, Markdown pages) a chart is a fenced code block whose language is `chart`:

````markdown
```chart
type: line
title: Requests per hour
hour,requests
09:00,120
10:00,184
```
````

A dashboard card takes the same text with or without the fence: an opening ```` ```chart ```` line and a closing ```` ``` ```` line are removed when they are there.

## Settings

Lines at the start of the block that look like `key: value` are settings. A key starts with a letter and has only letters and digits, and the colon is followed by a space (or ends the line). Blank lines between settings are fine. The first line that is not blank and not a setting is the CSV header.

| Key | Values | Default |
| --- | --- | --- |
| `type` | `bar`, `line`, `area`, `donut`, `stackedBar` | `bar` |
| `title` | any text | none |
| `unit` | text shown with the values, for example `tok`, `ms` or `USD` (`USD` prints as `$`) | none |
| `x` | the name of the column that holds the labels | the first column |
| `stack` | `normal` or `percent` (how stacked bars add up) | `normal` |

Keys are case-sensitive. Unknown keys are ignored, so a chart written for a newer version still draws in an older one. A setting with an empty value counts as not set; when a key appears twice, the last line wins.

## CSV rules

- The first CSV line is the header: one name per column. A chart needs at least two columns and at least one data row.
- The delimiter is picked from the text: comma, semicolon, tab or pipe, whichever splits the first lines most evenly.
- Fields may be quoted with `"`; a doubled `""` inside quotes is one quote character.
- Every cell is trimmed. Blank lines are skipped. A short row is filled with empty cells; extra cells at the end of a row are dropped.
- The `x` column gives the labels (the bars, points or slices, in order). Every other column is one series, named after its header.
- A `donut` uses only the first column that holds numbers; its labels name the slices.

## Values and gaps

A value is a number after spaces and `_` are removed, so `1 200` and `1_200` both read as 1200. Use a dot for decimals (`3.5`). An empty cell, or a cell that is not a number (`n/a`, `-`, `12%`), is a gap: a bar is left out and a line or area breaks at that point instead of dropping to zero.

## Limits

| Limit | Value |
| --- | --- |
| Source text, fence included | 20,000 characters |
| Data rows | 500 |
| Series (columns other than `x`) | 8 |

## Errors

When a chart cannot be drawn, the parser returns one short English message and the app shows it under a translated heading. The checks run in this order, and the first one that fails is reported:

| Message | Fix |
| --- | --- |
| `chart source over 20000 characters` | Aggregate the data or split it into several charts |
| `unknown chart type "<type>"` | Use one of the five types above |
| `a chart needs at least two columns` | Add a label column and at least one value column |
| `a chart needs at least one data row` | Add rows under the header |
| `x column "<name>" not found` | Make `x` match a header name exactly |
| `stack must be normal or percent` | Fix the `stack` value |
| `at most 8 series` | Drop or merge value columns |
| `at most 500 rows` | Aggregate rows, for example by day instead of by hour |

## Examples

### bar

```chart
title: Cost per model
unit: USD
model,cost
opus,3.5
sonnet,1.25
haiku,0.2
```

### line

```chart
type: line
title: Median reply time
unit: ms
day,claude,codex
mon,820,910
tue,790,
wed,760,880
```

The empty `codex` cell on Tuesday leaves a gap in that line.

### area

```chart
type: area
title: Open tasks
week,open
w49,12
w50,18
w51,9
```

### donut

```chart
type: donut
title: Tokens by project
project,tokens
web,1_200_000
api,640_000
docs,95_000
```

### stackedBar

```chart
type: stackedBar
title: Tokens, last 3 days
unit: tok
stack: percent
day,claude,codex
12-19,100,50
12-20,1_000,250
12-21,400,400
```

With `stack: percent` each bar fills the full height and shows each series' share; with `stack: normal` the bars show the totals.
