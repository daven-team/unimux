//! The `help` texts of the Dashboard: what a card's body can be (part of the topic `dashboard`) and the chart format (the
//! topic `charts`, in short what docs/dashboard-charts.md says). Their examples are checked against the model by the app's
//! tests (`unimux-app/src/mcp_app/dashboard.rs`).

/// One body per line; every field of the model is in one of them.
pub const CARDS_HELP: &str = r##"A card's body is one of these (caption, change, trend and progress may be left out):
{"kind":"stat","value":7,"caption":"open pull requests","change":{"text":"+2 today","direction":"up","tone":"warning"},"trend":[3,5,7],"progress":{"value":7,"max":10,"shape":"bar"}}
{"kind":"numbers","items":[{"label":"Passed","value":128},{"label":"Failed","value":2,"caption":"both flaky"}]}
{"kind":"chart","source":"type: line\nday,builds\nmon,4\ntue,7"}
{"kind":"table","columns":["Branch","Status"],"rows":[["main","ok"],["dev",null]]}
{"kind":"text","markdown":"**Release** is ready."}
direction: up, down, flat. tone: ok, warning, danger, neutral. shape: bar, ring.
At most: 60 cards, 30 pages, title 80 characters, request 500, value 40, caption 120, trend 2 to 60 numbers, 2 to 4 items, table 50 rows and 12 columns, markdown 2000.
setRefresh runs a script of the project (cwd: the project folder) on an interval and shows its output as the card's body: JSON of the body, or plain text. The user must allow the exact script first, and again after every change of it. A refresh never calls a model."##;

pub const CHARTS_HELP: &str = r#"A chart is plain text: a few "key: value" lines, then CSV. It is the source of a chart card, or a fenced block with the language chart in a Markdown page or an answer.
Keys, all optional: type (bar, line, area, donut, stackedBar; default bar), title, unit (shown with the values, e.g. ms, USD), x (the column with the labels; default the first), stack (normal or percent, for stackedBar).
CSV: the first line is the header, at least two columns and one row. The x column has the labels, every other column is one series; a donut uses the first column with numbers. Separate with comma, semicolon, tab or |; quote a field with ". Decimals have a dot; an empty cell is a gap.
At most 20,000 characters, 500 rows, 8 series.

type: bar
title: Cost per model
unit: USD
model,cost
opus,3.5
haiku,0.2

type: line
unit: ms
day,claude,codex
mon,820,910
tue,790,

type: area
week,open
w49,12
w50,18

type: donut
project,tokens
web,1200000
api,640000

type: stackedBar
stack: percent
day,claude,codex
12-19,100,50
12-20,1000,250"#;
