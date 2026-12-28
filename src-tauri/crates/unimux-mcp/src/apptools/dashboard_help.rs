//! The `help` texts of the Dashboard: what a card's body can be (part of the topic `dashboard`), the chart format (the
//! topic `charts`, in short what docs/dashboard-charts.md says) and the refresh scripts (the topic `dashboard-scripts`).
//! Their examples are checked against the model by the app's tests (`unimux-app/src/mcp_app/dashboard.rs`).

/// One body per line; every field of the model is in one of them.
pub const CARDS_HELP: &str = r##"A card's body is one of these (caption, change, trend and progress may be left out):
{"kind":"stat","value":7,"caption":"open pull requests","change":{"text":"+2 today","direction":"up","tone":"warning"},"trend":[3,5,7],"progress":{"value":7,"max":10,"shape":"bar"}}
{"kind":"numbers","items":[{"label":"Passed","value":128},{"label":"Failed","value":2,"caption":"both flaky"}]}
{"kind":"chart","source":"type: line\nday,builds\nmon,4\ntue,7"}
{"kind":"table","columns":["Branch","Status"],"rows":[["main","ok"],["dev",null]]}
{"kind":"text","markdown":"**Release** is ready."}
direction: up, down, flat. tone: ok, warning, danger, neutral. shape: bar, ring.
Size: cols and rows on a grid of 4 columns, 1 to 4 each, or the name of a size; add needs one of the two. The user may resize every card: keep their size unless they ask. Smallest that reads well: stat, text and a donut chart 1x1; numbers 1x1 for two, else 2x1 or 1x2; other charts 2x1 or 1x2; table 1x2.
At most: 60 cards, 30 pages, title 80 characters, request 500, value 40, caption 120, trend 2 to 60 numbers, 2 to 4 items, table 50 rows and 12 columns, markdown 2000.
setRefresh runs a script of the project (cwd: the project folder) on an interval and shows its output as the card's body: JSON of the body, or plain text. The user must allow the exact script first, and again after every change of it. A refresh never calls a model.
Pages: read gives the text of your own page in parts of about 30 KB; while the answer has nextOffset, read again with it as offset. update with content writes the whole page; with "replace":{"old":"...","new":"..."} it changes one part and leaves the rest: old is copied exactly from the page and has to be in it once.
A run of a routine may start in a new thread or cell, and each run owns what the runs before it added: look for the page with list and update it instead of adding a copy."##;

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

pub const DASHBOARD_SCRIPTS_HELP: &str = r#"A refresh script updates one of your cards on an interval, without you. A refresh never calls a model.
1. Write the script to <project>/.unimux/dashboard/<name>.<ext>, or better into a folder of its own there: the code files beside it belong to the consent, so a new or changed one asks the user again. It runs in the project folder, with the user's rights and only the environment variables that programs need to find their files: a command line tool the user is signed in to works (gh), but no tokens or API keys are passed.
2. dashboard {"action":"setRefresh","cardId":"...","argv":["node",".unimux/dashboard/prs/prs.js"],"everySeconds":900,"parse":"auto"}. "clear":true instead of argv removes the refresh.
argv: the program, then one element per argument. There is no shell: no pipes, && or variables. Give every file its own element, relative to the project folder; a file or folder outside the project is refused, and so is the project folder itself as an argument (the script already runs there). The program (node, python, python3, py, pwsh, ...) is looked up in the PATH the user's terminal has. A .cmd or .bat file is refused (name the real program: "node script.js", not "npm run"), and so is the Python stub of the Microsoft Store (the user has to install Python).
Consent: the user sees the command, the files it names and the code files beside them, and allows exactly that content. Any change of the command, the interval or a file asks again, and nothing runs until then. A script that came with a clone or a pull never runs before the user allows it here. Denied: the refresh is removed; do not set it again unasked. {"pending":true}: the question is still open; do not repeat the call.
First run: once the script is allowed, the answer waits for it. "firstRun":"ok", or {"failed":"exit|timeout|output|start|consent","message":"..."}: repair the script and call setRefresh again (the user is asked about its new content). "not run yet": refreshes are paused or others run before it; dashboard list has lastRefresh later.
Limits: every 60 s or more, 20 s per run, 64 KB of output, 2 scripts at a time. After a failure the card keeps its last value and the next try waits twice as long, up to an hour. The user can pause a card or all scripts.
Output (parse: auto, json or text; auto takes JSON when the output starts with {, [ or "):
json: one object with the fields of the card's body, of the same kind, e.g. {"value":7,"caption":"open pull requests"} for stat. A chart or text card also takes a JSON string.
text, stat: the value on the first line, the caption on the second.
text, numbers: 2 to 4 lines "label: value".
text, chart: the chart source, see help {topic:"charts"}.
text, table: CSV, the first line has the columns.
text, text: the Markdown itself.
The output is shown to the user as plain text and is never returned to you; dashboard list says only when the last run was and why it failed. Print errors to stderr and exit with a code other than 0."#;
