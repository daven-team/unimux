//! The Dashboard model: the Rust side of `src/shared/dashboard.ts` (same JSON shapes, same limits, same checks). The limits
//! are checked by the `check_*` functions, which the decoder and `apply_change` share; serde checks the shapes.

use crate::apply::{ReadOnlyCause, Refusal};
use crate::chart::validate_chart;
use serde::de::value::MapAccessDeserializer;
use serde::de::{MapAccess, Visitor};
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use serde_json::Value;
use std::collections::HashSet;
use std::fmt;
use unimux_core::utf16::js_trim;

/// Character limits count Unicode code points ([`code_points`]), `page_bytes` counts UTF-8 bytes.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Limits {
    pub cards: usize,
    pub pages: usize,
    pub title: usize,
    pub request: usize,
    pub chart_source: usize,
    pub markdown: usize,
    pub table_rows: usize,
    pub table_columns: usize,
    pub table_cell: usize,
    pub stat_value: usize,
    pub caption: usize,
    pub change_text: usize,
    pub label: usize,
    pub trend_min: usize,
    pub trend_max: usize,
    pub numbers_min: usize,
    pub numbers_max: usize,
    pub page_bytes: usize,
    pub argv_items: usize,
    pub argv_item: usize,
    pub min_every_seconds: u32,
    pub max_every_seconds: u32,
}

pub const LIMITS: Limits = Limits {
    cards: 60,
    pages: 30,
    title: 80,
    request: 500,
    chart_source: 20_000,
    markdown: 2_000,
    table_rows: 50,
    table_columns: 12,
    table_cell: 200,
    stat_value: 40,
    caption: 120,
    change_text: 40,
    label: 40,
    trend_min: 2,
    trend_max: 60,
    numbers_min: 2,
    numbers_max: 4,
    page_bytes: 524_288,
    argv_items: 32,
    argv_item: 4_096,
    min_every_seconds: 60,
    max_every_seconds: 86_400,
};

/// The Unicode code points of a string (TS `Array.from(s).length`).
pub fn code_points(s: &str) -> usize {
    s.chars().count()
}

// ---- types --------------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OwnerKind {
    Thread,
    Cell,
    Agent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CardSize {
    Small,
    Wide,
    Tall,
    Large,
    Full,
    FullTall,
}

/// The columns and rows a card takes on the 4-column grid.
pub fn span(size: CardSize) -> (u8, u8) {
    match size {
        CardSize::Small => (1, 1),
        CardSize::Wide => (2, 1),
        CardSize::Tall => (1, 2),
        CardSize::Large => (2, 2),
        CardSize::Full => (4, 2),
        CardSize::FullTall => (4, 4),
    }
}

const CARD_SIZES: [CardSize; 6] =
    [CardSize::Small, CardSize::Wide, CardSize::Tall, CardSize::Large, CardSize::Full, CardSize::FullTall];

/// The most columns and rows of a card.
pub const SPAN_MAX: u8 = 4;

/// The named size with the fewest columns and rows of difference; of two equally close ones the first.
pub fn nearest_size((cols, rows): (u8, u8)) -> CardSize {
    let away = |size: CardSize| span(size).0.abs_diff(cols) + span(size).1.abs_diff(rows);
    // `min_by_key` keeps the first of equal ones.
    CARD_SIZES.into_iter().min_by_key(|size| away(*size)).unwrap_or(CardSize::Small)
}

/// JavaScript's `Number.MAX_SAFE_INTEGER`.
const MAX_SAFE_INTEGER: i64 = (1 << 53) - 1;

/// A number written the way `JSON.stringify` writes it: `7`, not `7.0`.
#[derive(Debug, Clone, Copy, PartialEq, PartialOrd, Deserialize)]
#[serde(transparent)]
pub struct JsNum(pub f64);

impl From<f64> for JsNum {
    fn from(n: f64) -> JsNum {
        JsNum(n)
    }
}

impl Serialize for JsNum {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        if self.0.fract() == 0.0 && self.0.abs() <= MAX_SAFE_INTEGER as f64 {
            serializer.serialize_i64(self.0 as i64)
        } else {
            serializer.serialize_f64(self.0)
        }
    }
}

fn js_number<S: Serializer>(n: &f64, serializer: S) -> Result<S::Ok, S::Error> {
    JsNum(*n).serialize(serializer)
}

/// A number or a text.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Scalar {
    Num(#[serde(serialize_with = "js_number")] f64),
    Text(String),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Direction {
    Up,
    Down,
    Flat,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ChangeTone {
    Ok,
    Warning,
    Danger,
    Neutral,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase")]
pub struct StatChange {
    pub text: String,
    pub direction: Direction,
    pub tone: ChangeTone,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ProgressShape {
    Bar,
    Ring,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase")]
pub struct Progress {
    pub value: JsNum,
    pub max: JsNum,
    pub shape: ProgressShape,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase")]
pub struct NumberItem {
    pub label: String,
    pub value: Scalar,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub caption: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum CardBody {
    Stat {
        value: Scalar,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        caption: Option<String>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        change: Option<StatChange>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        trend: Option<Vec<JsNum>>,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        progress: Option<Progress>,
    },
    Numbers {
        items: Vec<NumberItem>,
    },
    Chart {
        source: String,
    },
    Table {
        columns: Vec<String>,
        rows: Vec<Vec<Option<Scalar>>>,
    },
    Text {
        markdown: String,
    },
}

impl CardBody {
    /// The `kind` tag of the JSON.
    pub fn kind(&self) -> &'static str {
        match self {
            CardBody::Stat { .. } => "stat",
            CardBody::Numbers { .. } => "numbers",
            CardBody::Chart { .. } => "chart",
            CardBody::Table { .. } => "table",
            CardBody::Text { .. } => "text",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ParseMode {
    Auto,
    Json,
    Text,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase")]
pub struct RefreshSpec {
    /// The program and its arguments; never a shell line.
    pub argv: Vec<String>,
    #[serde(deserialize_with = "count_u32")]
    pub every_seconds: u32,
    pub parse: ParseMode,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RefreshFailKind {
    Exit,
    Timeout,
    Output,
    Start,
    Consent,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase")]
pub struct LastRefresh {
    #[serde(deserialize_with = "whole")]
    pub at: i64,
    pub ok: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub kind: Option<RefreshFailKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

/// Who wrote the current body: an agent, or the card's refresh script (then it is shown as plain text only).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BodyFrom {
    Agent,
    Script,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase")]
pub struct Card {
    pub id: String,
    pub owner_kind: OwnerKind,
    pub owner_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub title: String,
    /// The user's words that asked for the card.
    pub request: String,
    /// The named size closest to the card: all that a build without `cols` and `rows` knows.
    pub size: CardSize,
    /// The columns and rows (1 to 4), both or none: only when no named size is the same. Read them with [`Card::span`].
    #[serde(default, deserialize_with = "side", skip_serializing_if = "Option::is_none")]
    pub cols: Option<u8>,
    #[serde(default, deserialize_with = "side", skip_serializing_if = "Option::is_none")]
    pub rows: Option<u8>,
    /// 0-based order, equal to the index in `cards`.
    #[serde(deserialize_with = "count")]
    pub position: u64,
    pub body: CardBody,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub refresh: Option<RefreshSpec>,
    #[serde(default, deserialize_with = "flag", skip_serializing_if = "is_false")]
    pub refresh_paused: bool,
    #[serde(default, deserialize_with = "optional_count_u32", skip_serializing_if = "Option::is_none")]
    pub failures: Option<u32>,
    #[serde(deserialize_with = "whole")]
    pub updated_at: i64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub last_refresh: Option<LastRefresh>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub body_from: Option<BodyFrom>,
}

impl Card {
    /// The columns and rows the card takes.
    pub fn span(&self) -> (u8, u8) {
        let (cols, rows) = span(self.size);
        (self.cols.unwrap_or(cols), self.rows.unwrap_or(rows))
    }

    /// Gives the card its size: the closest name, with the columns and rows beside it when the name does not say them.
    pub(crate) fn set_span(&mut self, (cols, rows): (u8, u8)) {
        self.size = nearest_size((cols, rows));
        let named = span(self.size) == (cols, rows);
        (self.cols, self.rows) = if named { (None, None) } else { (Some(cols), Some(rows)) };
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PageKind {
    Markdown,
    Html,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase")]
pub struct Page {
    pub id: String,
    pub owner_kind: OwnerKind,
    pub owner_id: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub project_id: Option<String>,
    pub title: String,
    pub kind: PageKind,
    pub content: String,
    #[serde(default, deserialize_with = "flag", skip_serializing_if = "is_false")]
    pub main: bool,
    /// The dashboard revision that last changed `content`.
    #[serde(deserialize_with = "count")]
    pub rev: u64,
    #[serde(deserialize_with = "whole")]
    pub updated_at: i64,
}

/// `read_only`, `read_only_cause` and `damaged` exist on the wire only, never in the file. Read a file with
/// [`decode_dashboard`]: the derived `Deserialize` is strict and checks no limits.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(remote = "Self", rename_all = "camelCase")]
pub struct Dashboard {
    /// Always 1.
    pub version: u32,
    #[serde(deserialize_with = "count")]
    pub revision: u64,
    pub cards: Vec<Card>,
    pub pages: Vec<Page>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub read_only: bool,
    /// Why it is read-only, when the store knows it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub read_only_cause: Option<ReadOnlyCause>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub damaged: bool,
}

pub fn empty_dashboard() -> Dashboard {
    Dashboard {
        version: 1,
        revision: 0,
        cards: Vec::new(),
        pages: Vec::new(),
        read_only: false,
        read_only_cause: None,
        damaged: false,
    }
}

/// What a card and a page have in common.
pub(crate) trait Item {
    fn id(&self) -> &str;
    fn owner(&self) -> (OwnerKind, &str);
}

impl Item for Card {
    fn id(&self) -> &str {
        &self.id
    }
    fn owner(&self) -> (OwnerKind, &str) {
        (self.owner_kind, &self.owner_id)
    }
}

impl Item for Page {
    fn id(&self) -> &str {
        &self.id
    }
    fn owner(&self) -> (OwnerKind, &str) {
        (self.owner_kind, &self.owner_id)
    }
}

// ---- serde helpers ------------------------------------------------------------------------------------------------

/// serde fills a struct from a JSON array too, by the order of its fields; `src/shared/dashboard.ts` takes objects only. With
/// `remote = "Self"` the derived functions are the type's own ones, and these impls let nothing but an object reach them.
macro_rules! only_from_objects {
    ($($type:ident),+) => {$(
        impl<'de> Deserialize<'de> for $type {
            fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<$type, D::Error> {
                struct Object;
                impl<'de> Visitor<'de> for Object {
                    type Value = $type;
                    fn expecting(&self, f: &mut fmt::Formatter) -> fmt::Result {
                        f.write_str("an object")
                    }
                    fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<$type, A::Error> {
                        $type::deserialize(MapAccessDeserializer::new(map))
                    }
                }
                deserializer.deserialize_map(Object)
            }
        }

        impl Serialize for $type {
            fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
                $type::serialize(self, serializer)
            }
        }
    )+};
}

only_from_objects!(StatChange, Progress, NumberItem, CardBody, RefreshSpec, LastRefresh, Card, Page, Dashboard);

fn is_false(b: &bool) -> bool {
    !b
}

/// The columns or rows of a card; anything but a whole number from 1 to 4 counts as none, which leaves the named size.
fn side<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<u8>, D::Error> {
    let n = Value::deserialize(deserializer)?.as_f64();
    Ok(n.filter(|n| n.fract() == 0.0 && (1.0..=f64::from(SPAN_MAX)).contains(n)).map(|n| n as u8))
}

/// A missing or null flag is false.
fn flag<'de, D: Deserializer<'de>>(deserializer: D) -> Result<bool, D::Error> {
    Ok(Option::deserialize(deserializer)?.unwrap_or(false))
}

/// JavaScript's `Number.isSafeInteger`; `7.0` is the whole number 7, like in JSON.parse.
struct Whole(i64);

impl<'de> Deserialize<'de> for Whole {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Whole, D::Error> {
        let n = f64::deserialize(deserializer)?;
        if n.fract() == 0.0 && n.abs() <= MAX_SAFE_INTEGER as f64 {
            Ok(Whole(n as i64))
        } else {
            Err(serde::de::Error::custom("expected a whole number"))
        }
    }
}

impl Whole {
    fn count<E: serde::de::Error>(self) -> Result<u64, E> {
        u64::try_from(self.0).map_err(|_| E::custom("expected a number that is not negative"))
    }
}

fn saturated(n: u64) -> u32 {
    u32::try_from(n).unwrap_or(u32::MAX)
}

fn whole<'de, D: Deserializer<'de>>(deserializer: D) -> Result<i64, D::Error> {
    Ok(Whole::deserialize(deserializer)?.0)
}

fn count<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u64, D::Error> {
    Whole::deserialize(deserializer)?.count()
}

fn count_u32<'de, D: Deserializer<'de>>(deserializer: D) -> Result<u32, D::Error> {
    count(deserializer).map(saturated)
}

fn optional_count_u32<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<u32>, D::Error> {
    Option::<Whole>::deserialize(deserializer)?.map(|n| n.count().map(saturated)).transpose()
}

// ---- checks -------------------------------------------------------------------------------------------------------
// Same order and wording as the field checks of `src/shared/dashboard.ts`, so the first refusal is the same one.

type Checked<T = ()> = Result<T, Refusal>;

fn check_text(text: &str, name: &str, max: usize, refusal: fn(String) -> Refusal) -> Checked {
    // A string never has more code points than bytes, so a short one needs no counting.
    if text.len() > max && code_points(text) > max {
        return Err(refusal(format!("{name} is longer than {max} characters")));
    }
    Ok(())
}

pub(crate) fn check_whole(n: i64, name: &str) -> Checked<i64> {
    if (-MAX_SAFE_INTEGER..=MAX_SAFE_INTEGER).contains(&n) {
        Ok(n)
    } else {
        Err(Refusal::Content(format!("{name} must be a whole number")))
    }
}

pub(crate) fn check_id(id: &str, name: &str) -> Checked<String> {
    if id.is_empty() { Err(Refusal::Content(format!("{name} must be a non-empty text"))) } else { Ok(id.to_owned()) }
}

/// The trimmed title.
pub(crate) fn check_title(title: &str) -> Checked<String> {
    let title = js_trim(title);
    if title.is_empty() {
        return Err(Refusal::Content("title is empty".into()));
    }
    check_text(title, "title", LIMITS.title, Refusal::Content)?;
    Ok(title.to_owned())
}

pub(crate) fn check_request(request: &str) -> Checked<String> {
    check_text(request, "request", LIMITS.request, Refusal::Content)?;
    Ok(request.to_owned())
}

pub(crate) fn check_page_content(content: &str) -> Checked<String> {
    if content.len() > LIMITS.page_bytes {
        return Err(Refusal::Content(format!("content is larger than {} bytes", LIMITS.page_bytes)));
    }
    Ok(content.to_owned())
}

fn check_finite(n: f64, name: &str) -> Checked<f64> {
    if n.is_finite() { Ok(n) } else { Err(Refusal::Content(format!("{name} must be a finite number"))) }
}

fn check_scalar(value: &Scalar, name: &str, max: usize) -> Checked {
    match value {
        Scalar::Num(n) => check_finite(*n, name).map(drop),
        Scalar::Text(text) => check_text(text, name, max, Refusal::Content),
    }
}

fn check_caption(caption: Option<&String>, name: &str) -> Checked {
    caption.map_or(Ok(()), |caption| check_text(caption, name, LIMITS.caption, Refusal::Content))
}

/// The limits of a card body; a chart must also parse.
pub fn check_body(body: &CardBody) -> Result<(), Refusal> {
    let refuse = |detail: String| Err(Refusal::Content(detail));
    match body {
        CardBody::Stat { value, caption, change, trend, progress } => {
            check_scalar(value, "value", LIMITS.stat_value)?;
            check_caption(caption.as_ref(), "caption")?;
            if let Some(change) = change {
                check_text(&change.text, "change.text", LIMITS.change_text, Refusal::Content)?;
            }
            if let Some(trend) = trend {
                if !(LIMITS.trend_min..=LIMITS.trend_max).contains(&trend.len()) {
                    return refuse(format!("trend must have {} to {} numbers", LIMITS.trend_min, LIMITS.trend_max));
                }
                for n in trend {
                    check_finite(n.0, "trend value")?;
                }
            }
            if let Some(progress) = progress {
                let value = check_finite(progress.value.0, "progress.value")?;
                let max = check_finite(progress.max.0, "progress.max")?;
                if max <= 0.0 {
                    return refuse("progress.max must be above 0".into());
                }
                if !(0.0..=max).contains(&value) {
                    return refuse("progress.value must be between 0 and progress.max".into());
                }
            }
        }
        CardBody::Numbers { items } => {
            if !(LIMITS.numbers_min..=LIMITS.numbers_max).contains(&items.len()) {
                return refuse(format!("items must have {} to {} entries", LIMITS.numbers_min, LIMITS.numbers_max));
            }
            for item in items {
                check_text(&item.label, "item label", LIMITS.label, Refusal::Content)?;
                check_scalar(&item.value, "item value", LIMITS.stat_value)?;
                check_caption(item.caption.as_ref(), "item caption")?;
            }
        }
        CardBody::Chart { source } => {
            check_text(source, "chart source", LIMITS.chart_source, Refusal::Chart)?;
            validate_chart(source).map_err(Refusal::Chart)?;
        }
        CardBody::Table { columns, rows } => {
            if !(1..=LIMITS.table_columns).contains(&columns.len()) {
                return refuse(format!("columns must have 1 to {} entries", LIMITS.table_columns));
            }
            for name in columns {
                check_text(name, "column name", LIMITS.table_cell, Refusal::Content)?;
            }
            if rows.len() > LIMITS.table_rows {
                return refuse(format!("rows must be a list of at most {} rows", LIMITS.table_rows));
            }
            for row in rows {
                if row.len() != columns.len() {
                    return refuse(format!("every table row must have {} cells", columns.len()));
                }
                for cell in row.iter().flatten() {
                    check_scalar(cell, "table cell", LIMITS.table_cell)?;
                }
            }
        }
        CardBody::Text { markdown } => check_text(markdown, "markdown", LIMITS.markdown, Refusal::Content)?,
    }
    Ok(())
}

/// A refresh spec for a card of `project_id` (its scripts run in the project, so a card without one cannot have any).
pub(crate) fn check_refresh(refresh: &RefreshSpec, project_id: Option<&String>) -> Checked {
    let refuse = |detail: String| Err(Refusal::Refresh(detail));
    if !(1..=LIMITS.argv_items).contains(&refresh.argv.len()) {
        return refuse(format!("argv must have 1 to {} entries", LIMITS.argv_items));
    }
    for item in &refresh.argv {
        check_text(item, "argv entry", LIMITS.argv_item, Refusal::Refresh)?;
    }
    if js_trim(&refresh.argv[0]).is_empty() {
        return refuse("argv must start with a program".into());
    }
    let (min, max) = (LIMITS.min_every_seconds, LIMITS.max_every_seconds);
    if !(min..=max).contains(&refresh.every_seconds) {
        return refuse(format!("everySeconds must be a whole number from {min} to {max}"));
    }
    if project_id.is_none() {
        return refuse("a refresh needs a card with a project".into());
    }
    Ok(())
}

// ---- decoder ------------------------------------------------------------------------------------------------------

/// Checks an owner and a project id (present ones must not be empty) and trims the title.
fn check_head(id: &str, owner_id: &str, project_id: Option<&String>, title: &mut String) -> Checked {
    check_id(id, "id")?;
    check_id(owner_id, "ownerId")?;
    if let Some(project_id) = project_id {
        check_id(project_id, "projectId")?;
    }
    *title = check_title(title)?;
    Ok(())
}

fn check_card(mut card: Card) -> Checked<Card> {
    check_head(&card.id, &card.owner_id, card.project_id.as_ref(), &mut card.title)?;
    check_request(&card.request)?;
    check_body(&card.body)?;
    if let Some(refresh) = &card.refresh {
        check_refresh(refresh, card.project_id.as_ref())?;
    }
    let sides = card.cols.zip(card.rows);
    card.set_span(sides.unwrap_or(span(card.size)));
    Ok(card)
}

fn check_page(mut page: Page) -> Checked<Page> {
    check_head(&page.id, &page.owner_id, page.project_id.as_ref(), &mut page.title)?;
    check_page_content(&page.content)?;
    Ok(page)
}

/// The items that have the right shape and pass `check`; an id seen before is dropped too.
fn decode_items<'a, T: Deserialize<'a> + Item>(raw: Option<&'a Value>, check: fn(T) -> Checked<T>) -> Vec<T> {
    let mut seen = HashSet::new();
    let entries = raw.and_then(Value::as_array).map_or(&[][..], Vec::as_slice);
    entries
        .iter()
        .filter_map(|entry| check(T::deserialize(entry).ok()?).ok())
        .filter(|item| seen.insert(item.id().to_owned()))
        .collect()
}

pub(crate) fn renumber(cards: &mut [Card]) {
    for (position, card) in (0..).zip(cards) {
        card.position = position;
    }
}

/// Lenient: an item that fails validation is dropped, the rest stays. A newer version is read as well as it can be,
/// read-only. Anything that is not an object gives an empty dashboard.
pub fn decode_dashboard(raw: &Value) -> Dashboard {
    let mut dashboard = empty_dashboard();
    let Some(raw) = raw.as_object() else { return dashboard };

    dashboard.revision = raw.get("revision").and_then(|v| count(v).ok()).unwrap_or(0);
    dashboard.cards = decode_items(raw.get("cards"), check_card);
    dashboard.cards.sort_by_key(|card| card.position);
    dashboard.cards.truncate(LIMITS.cards);
    renumber(&mut dashboard.cards);

    dashboard.pages = decode_items(raw.get("pages"), check_page);
    dashboard.pages.truncate(LIMITS.pages);
    // The first main page stays the only one.
    for page in dashboard.pages.iter_mut().filter(|page| page.main).skip(1) {
        page.main = false;
    }

    let is_true = |key: &str| raw.get(key).and_then(Value::as_bool) == Some(true);
    dashboard.read_only = is_true("readOnly") || raw.get("version").and_then(Value::as_f64).is_some_and(|version| version > 1.0);
    dashboard.damaged = is_true("damaged");
    dashboard
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn spans_match_the_spec() {
        use CardSize::*;
        assert_eq!([Small, Wide, Tall, Large, Full, FullTall].map(span), [(1, 1), (2, 1), (1, 2), (2, 2), (4, 2), (4, 4)]);
    }

    #[test]
    fn every_other_span_has_the_name_closest_to_it() {
        use CardSize::*;
        let near = [(3, 1), (4, 1), (3, 2), (1, 3), (2, 3), (4, 3), (3, 4), (1, 4)].map(nearest_size);
        assert_eq!(near, [Wide, Full, Large, Tall, Large, Full, FullTall, Tall]);
    }

    #[test]
    fn whole_numbers_are_written_like_json_stringify() {
        let body = CardBody::Stat {
            value: Scalar::Num(7.0),
            caption: None,
            change: None,
            trend: Some(vec![JsNum(-0.0), JsNum(2.5), JsNum(9_007_199_254_740_991.0)]),
            progress: Some(Progress { value: 1.0.into(), max: 3.0.into(), shape: ProgressShape::Bar }),
        };
        let text = r#"{"kind":"stat","value":7,"trend":[0,2.5,9007199254740991],"progress":{"value":1,"max":3,"shape":"bar"}}"#;
        assert_eq!(serde_json::to_string(&body).unwrap(), text);
    }

    #[test]
    fn page_content_is_limited_in_utf8_bytes() {
        assert!(check_page_content(&"\u{105}".repeat(262_144)).is_ok());
        assert!(matches!(check_page_content(&"\u{105}".repeat(262_145)), Err(Refusal::Content(_))));
    }

    #[test]
    fn a_whole_float_in_a_hand_edited_file_is_still_a_whole_number() {
        let raw: Value = serde_json::from_str(r#"{"version":1,"revision":4.0,"cards":[],"pages":[]}"#).unwrap();
        assert_eq!(decode_dashboard(&raw).revision, 4);
    }

    #[test]
    fn the_file_never_carries_the_wire_marks_when_they_are_off() {
        assert_eq!(
            serde_json::to_value(empty_dashboard()).unwrap(),
            json!({ "version": 1, "revision": 0, "cards": [], "pages": [] })
        );
    }
}
