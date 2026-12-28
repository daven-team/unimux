//! The only way the Dashboard changes: [`apply_change`], the Rust side of `applyChange` in `src/shared/dashboard.ts` (same
//! rules, checked in the same order). Parity: `test/golden/dashboard-apply.jsonl`.

use crate::model::{
    BodyFrom, Card, CardBody, CardSize, Dashboard, Item, LIMITS, LastRefresh, OwnerKind, Page, PageKind, RefreshFailKind,
    RefreshSpec, SPAN_MAX, check_body, check_id, check_page_content, check_refresh, check_request, check_title, check_whole,
    renumber, span,
};
use serde::ser::SerializeStruct as _;
use serde::{Deserialize, Deserializer, Serialize, Serializer};

const NO_SIZE: &str = "give a size, or cols and rows";

/// Who makes a change: an agent (a cell, a chat thread or a named agent), the user in the window, or the script runner.
#[derive(Debug, Clone, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Actor {
    pub owner_kind: OwnerKind,
    pub owner_id: String,
    pub user: bool,
    #[serde(default)]
    pub runner: bool,
}

impl Actor {
    pub fn user() -> Actor {
        Actor { owner_kind: OwnerKind::Cell, owner_id: String::new(), user: true, runner: false }
    }

    pub fn agent(kind: OwnerKind, id: &str) -> Actor {
        Actor { owner_kind: kind, owner_id: id.to_owned(), user: false, runner: false }
    }

    pub fn runner() -> Actor {
        Actor { owner_kind: OwnerKind::Cell, owner_id: String::new(), user: false, runner: true }
    }
}

/// Why a change was not made. The details are English: agents read them through MCP, the window translates the code.
#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
pub enum Refusal {
    #[error("{0}")]
    Limit(String),
    #[error("{0}")]
    UnknownCard(String),
    #[error("{0}")]
    Size(String),
    #[error("{0}")]
    Chart(String),
    #[error("{0}")]
    Content(String),
    #[error("{0}")]
    Refresh(String),
    #[error("{0}")]
    NotOwner(String),
    #[error("{0}")]
    ReadOnly(ReadOnlyCause),
}

/// Why nothing can be changed.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, thiserror::Error)]
#[serde(rename_all = "camelCase")]
pub enum ReadOnlyCause {
    #[error("the dashboard is switched off in the settings")]
    Off,
    #[error("the dashboard file was written by a newer unimux, so it is read-only")]
    NewerVersion,
    #[error("the dashboard file cannot be read, so nothing is written over it")]
    Unreadable,
    #[error("the dashboard file is damaged and could not be backed up, so nothing is written over it")]
    NoBackup,
    /// Only the mark of the snapshot is known.
    #[error("the dashboard is read-only")]
    Marked,
}

impl Refusal {
    pub fn code(&self) -> &'static str {
        match self {
            Refusal::Limit(_) => "limit",
            Refusal::UnknownCard(_) => "unknownCard",
            Refusal::Size(_) => "size",
            Refusal::Chart(_) => "chart",
            Refusal::Content(_) => "content",
            Refusal::Refresh(_) => "refresh",
            Refusal::NotOwner(_) => "notOwner",
            Refusal::ReadOnly(_) => "readOnly",
        }
    }

    pub fn detail(&self) -> String {
        self.to_string()
    }
}

/// `{code, detail}`
impl Serialize for Refusal {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut refusal = serializer.serialize_struct("Refusal", 2)?;
        refusal.serialize_field("code", self.code())?;
        refusal.serialize_field("detail", &self.detail())?;
        refusal.end()
    }
}

/// What a refresh script gave: `{ok: true, body}` or `{ok: false, failKind, message}`.
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(try_from = "RawRefreshResult")]
pub enum RefreshResult {
    Ok { body: CardBody },
    Failed { fail_kind: RefreshFailKind, message: String },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RawRefreshResult {
    ok: bool,
    body: Option<CardBody>,
    fail_kind: Option<RefreshFailKind>,
    message: Option<String>,
}

impl TryFrom<RawRefreshResult> for RefreshResult {
    type Error = &'static str;

    fn try_from(raw: RawRefreshResult) -> Result<RefreshResult, &'static str> {
        match raw {
            RawRefreshResult { ok: true, body: Some(body), .. } => Ok(RefreshResult::Ok { body }),
            RawRefreshResult { ok: false, fail_kind: Some(fail_kind), message: Some(message), .. } => {
                Ok(RefreshResult::Failed { fail_kind, message })
            }
            _ => Err("a refresh result needs a body, or failKind and message"),
        }
    }
}

/// One change. A JSON change of the wrong shape (an unknown size, a missing field) fails to deserialize; a limit is refused
/// by [`apply_change`].
#[derive(Debug, Clone, PartialEq, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum Change {
    Add {
        id: String,
        project_id: Option<String>,
        title: String,
        request: String,
        /// With `cols` and `rows`, see [`asked_span`].
        size: Option<CardSize>,
        cols: Option<i64>,
        rows: Option<i64>,
        body: CardBody,
        position: Option<i64>,
    },
    Update {
        id: String,
        title: Option<String>,
        request: Option<String>,
        size: Option<CardSize>,
        cols: Option<i64>,
        rows: Option<i64>,
        body: Option<CardBody>,
    },
    Move {
        id: String,
        position: i64,
    },
    Resize {
        id: String,
        size: Option<CardSize>,
        cols: Option<i64>,
        rows: Option<i64>,
    },
    Remove {
        id: String,
    },
    SetRefresh {
        id: String,
        /// `null` removes the refresh; a missing field is an error, so that a typo never removes one.
        #[serde(deserialize_with = "present")]
        refresh: Option<RefreshSpec>,
    },
    PauseRefresh {
        id: String,
        paused: bool,
    },
    RefreshResult {
        id: String,
        at: i64,
        result: RefreshResult,
    },
    PageCreate {
        id: String,
        project_id: Option<String>,
        title: String,
        page_kind: PageKind,
        content: String,
        main: Option<bool>,
    },
    PageUpdate {
        id: String,
        title: Option<String>,
        content: Option<String>,
        main: Option<bool>,
    },
    PageRemove {
        id: String,
    },
}

/// serde fills a missing `Option` field with `None` only when it has no `deserialize_with`.
fn present<'de, D: Deserializer<'de>>(deserializer: D) -> Result<Option<RefreshSpec>, D::Error> {
    Option::deserialize(deserializer)
}

fn check_actor_kind(change: &Change, actor: &Actor) -> Result<(), Refusal> {
    let refuse = |detail: &str| Err(Refusal::NotOwner(detail.into()));
    let is_result = matches!(change, Change::RefreshResult { .. });
    if actor.runner && !is_result {
        return refuse("the script runner only writes refresh results");
    }
    if !actor.runner && is_result {
        return refuse("only the script runner writes refresh results");
    }
    let for_user = matches!(
        change,
        Change::Move { .. }
            | Change::Resize { .. }
            | Change::Remove { .. }
            | Change::PauseRefresh { .. }
            | Change::PageRemove { .. }
    );
    if actor.user && !actor.runner && !for_user {
        return refuse("only agents add and edit cards and pages");
    }
    Ok(())
}

/// The index of a card or page this actor may change.
fn index_for<T: Item>(items: &[T], noun: &str, id: &str, actor: &Actor) -> Result<usize, Refusal> {
    let index =
        items.iter().position(|item| item.id() == id).ok_or_else(|| Refusal::UnknownCard(format!("{noun} {id} not found")))?;
    if !actor.user && !actor.runner && items[index].owner() != (actor.owner_kind, actor.owner_id.as_str()) {
        return Err(Refusal::NotOwner(format!("{noun} {id} belongs to another agent")));
    }
    Ok(index)
}

fn check_new<T: Item>(items: &[T], noun: &str, id: &str, max: usize) -> Result<String, Refusal> {
    if items.len() >= max {
        return Err(Refusal::Limit(format!("the dashboard already has {max} {noun}s")));
    }
    let id = check_id(id, "id")?;
    if items.iter().any(|item| item.id() == id) {
        return Err(Refusal::Content(format!("{noun} {id} already exists")));
    }
    Ok(id)
}

fn check_project(project_id: Option<&String>) -> Result<Option<String>, Refusal> {
    project_id.map(|id| check_id(id, "projectId")).transpose()
}

/// Puts a card at `position` (clamped to the list) and counts the positions again.
fn insert_card(cards: &mut Vec<Card>, card: Card, position: i64) {
    let at = usize::try_from(position.max(0)).unwrap_or(usize::MAX).min(cards.len());
    cards.insert(at, card);
    renumber(cards);
}

/// The columns and rows a change asks for: by the name of a size, by `cols` and `rows`, or both (`cols` and `rows` win).
/// What it leaves out stays as `now` has it, the span of the card, which a new card does not have.
fn asked_span(size: Option<CardSize>, cols: Option<i64>, rows: Option<i64>, now: Option<(u8, u8)>) -> Result<(u8, u8), Refusal> {
    let base = size.map(span).or(now);
    let side = |asked: Option<i64>, kept: Option<u8>, name: &str| match asked {
        None => kept.ok_or_else(|| Refusal::Size(NO_SIZE.into())),
        Some(n) => u8::try_from(n)
            .ok()
            .filter(|n| (1..=SPAN_MAX).contains(n))
            .ok_or_else(|| Refusal::Size(format!("{name} must be a whole number from 1 to {SPAN_MAX}"))),
    };
    Ok((side(cols, base.map(|b| b.0), "cols")?, side(rows, base.map(|b| b.1), "rows")?))
}

/// Never touches `snapshot`; an accepted change raises `revision` by 1.
pub fn apply_change(snapshot: &Dashboard, change: &Change, actor: &Actor, now_ms: i64) -> Result<Dashboard, Refusal> {
    if snapshot.read_only {
        return Err(Refusal::ReadOnly(ReadOnlyCause::Marked));
    }
    check_actor_kind(change, actor)?;
    let mut next = snapshot.clone();
    next.revision += 1;
    let (cards, pages, revision) = (&mut next.cards, &mut next.pages, next.revision);

    match change {
        Change::Add { id, project_id, title, request, size, cols, rows, body, position } => {
            let id = check_new(cards, "card", id, LIMITS.cards)?;
            let title = check_title(title)?;
            let request = check_request(request)?;
            let asked = asked_span(*size, *cols, *rows, None)?;
            let mut card = Card {
                id,
                owner_kind: actor.owner_kind,
                owner_id: actor.owner_id.clone(),
                title,
                request,
                size: CardSize::Small,
                cols: None,
                rows: None,
                position: 0,
                body: check_body(body).map(|()| body.clone())?,
                project_id: check_project(project_id.as_ref())?,
                refresh: None,
                refresh_paused: false,
                failures: None,
                updated_at: now_ms,
                last_refresh: None,
                body_from: Some(BodyFrom::Agent),
            };
            card.set_span(asked);
            let position = position.map_or(Ok(i64::MAX), |position| check_whole(position, "position"))?;
            insert_card(cards, card, position);
        }
        Change::Move { id, position } => {
            let index = index_for(cards, "card", id, actor)?;
            let position = check_whole(*position, "position")?;
            let mut card = cards.remove(index);
            card.updated_at = now_ms;
            insert_card(cards, card, position);
        }
        Change::Remove { id } => {
            cards.remove(index_for(cards, "card", id, actor)?);
            renumber(cards);
        }
        Change::Update { id, title, request, size, cols, rows, body } => {
            let card = card_for(cards, id, actor, now_ms)?;
            if let Some(title) = title {
                card.title = check_title(title)?;
            }
            if let Some(request) = request {
                card.request = check_request(request)?;
            }
            card.set_span(asked_span(*size, *cols, *rows, Some(card.span()))?);
            if let Some(body) = body {
                check_body(body)?;
                card.body = body.clone();
                card.body_from = Some(BodyFrom::Agent);
            }
        }
        Change::Resize { id, size, cols, rows } => {
            let card = card_for(cards, id, actor, now_ms)?;
            if size.is_none() && cols.is_none() && rows.is_none() {
                return Err(Refusal::Size(NO_SIZE.into()));
            }
            card.set_span(asked_span(*size, *cols, *rows, Some(card.span()))?);
        }
        Change::SetRefresh { id, refresh } => {
            let card = card_for(cards, id, actor, now_ms)?;
            card.last_refresh = None;
            if let Some(refresh) = refresh {
                check_refresh(refresh, card.project_id.as_ref())?;
                card.failures = Some(0);
            } else {
                // A pause set by the user outlives a new spec, but not the refresh itself.
                card.refresh_paused = false;
                card.failures = None;
            }
            card.refresh = refresh.clone();
        }
        Change::PauseRefresh { id, paused } => card_for(cards, id, actor, now_ms)?.refresh_paused = *paused,
        Change::RefreshResult { id, at, result } => {
            let card = card_for(cards, id, actor, now_ms)?;
            if card.refresh.is_none() {
                return Err(Refusal::Refresh(format!("card {id} has no refresh")));
            }
            let at = check_whole(*at, "at")?;
            match result {
                RefreshResult::Ok { body } => {
                    check_body(body)?;
                    if body.kind() != card.body.kind() {
                        let detail = format!("the script returned {}, the card shows {}", body.kind(), card.body.kind());
                        return Err(Refusal::Content(detail));
                    }
                    card.body = body.clone();
                    card.body_from = Some(BodyFrom::Script);
                    card.failures = Some(0);
                    card.last_refresh = Some(LastRefresh { at, ok: true, kind: None, message: None });
                }
                RefreshResult::Failed { fail_kind, message } => {
                    card.failures = Some(card.failures.unwrap_or(0).saturating_add(1));
                    card.last_refresh =
                        Some(LastRefresh { at, ok: false, kind: Some(*fail_kind), message: Some(message.clone()) });
                }
            }
        }
        Change::PageCreate { id, project_id, title, page_kind, content, main } => {
            let page = Page {
                id: check_new(pages, "page", id, LIMITS.pages)?,
                owner_kind: actor.owner_kind,
                owner_id: actor.owner_id.clone(),
                title: check_title(title)?,
                kind: *page_kind,
                content: check_page_content(content)?,
                project_id: check_project(project_id.as_ref())?,
                main: false,
                rev: revision,
                updated_at: now_ms,
            };
            let index = pages.len();
            pages.push(page);
            if *main == Some(true) {
                set_main(pages, index);
            }
        }
        Change::PageUpdate { id, title, content, main } => {
            let index = index_for(pages, "page", id, actor)?;
            let page = &mut pages[index];
            page.updated_at = now_ms;
            if let Some(title) = title {
                page.title = check_title(title)?;
            }
            if let Some(content) = content {
                let content = check_page_content(content)?;
                if content != page.content {
                    page.content = content;
                    page.rev = revision;
                }
            }
            match main {
                Some(true) => set_main(pages, index),
                Some(false) => page.main = false,
                None => {}
            }
        }
        Change::PageRemove { id } => {
            pages.remove(index_for(pages, "page", id, actor)?);
        }
    }
    Ok(next)
}

/// The card this actor may change, already marked as updated.
fn card_for<'a>(cards: &'a mut [Card], id: &str, actor: &Actor, now_ms: i64) -> Result<&'a mut Card, Refusal> {
    let index = index_for(cards, "card", id, actor)?;
    let card = &mut cards[index];
    card.updated_at = now_ms;
    Ok(card)
}

/// Makes one page the main one.
fn set_main(pages: &mut [Page], main: usize) {
    for (index, page) in pages.iter_mut().enumerate() {
        page.main = index == main;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::model::{Scalar, empty_dashboard};
    use serde_json::json;

    fn add(id: &str, body: CardBody) -> Change {
        Change::Add {
            id: id.into(),
            project_id: Some("p".into()),
            title: "T".into(),
            request: String::new(),
            size: Some(CardSize::Small),
            cols: None,
            rows: None,
            body,
            position: None,
        }
    }

    #[test]
    fn runner_only_writes_refresh_results() {
        let d = empty_dashboard();
        let add = add("a", CardBody::Text { markdown: "x".into() });
        assert!(matches!(apply_change(&d, &add, &Actor::runner(), 1), Err(Refusal::NotOwner(_))));
        assert!(apply_change(&d, &add, &Actor::agent(OwnerKind::Cell, "c1"), 1).is_ok());
    }

    #[test]
    fn a_number_that_is_not_finite_is_refused() {
        for value in [f64::NAN, f64::INFINITY] {
            let body = CardBody::Stat { value: Scalar::Num(value), caption: None, change: None, trend: None, progress: None };
            let refused = apply_change(&empty_dashboard(), &add("a", body), &Actor::agent(OwnerKind::Cell, "c1"), 1);
            assert!(matches!(refused, Err(Refusal::Content(_))));
        }
    }

    #[test]
    fn a_change_of_the_wrong_shape_does_not_deserialize() {
        for change in [
            json!({ "kind": "resize", "id": "a", "size": "huge" }),
            json!({ "kind": "resize", "id": "a", "cols": 1.5, "rows": 1 }),
            json!({ "kind": "move", "id": "a", "position": 1.5 }),
            json!({ "kind": "setRefresh", "id": "a" }),
            json!({ "kind": "refreshResult", "id": "a", "at": 1, "result": { "ok": true } }),
            json!({ "kind": "explode", "id": "a" }),
        ] {
            assert!(serde_json::from_value::<Change>(change.clone()).is_err(), "{change}");
        }
        let removal: Change = serde_json::from_value(json!({ "kind": "setRefresh", "id": "a", "refresh": null })).unwrap();
        assert_eq!(removal, Change::SetRefresh { id: "a".into(), refresh: None });
    }

    #[test]
    fn a_refusal_is_written_as_code_and_detail() {
        let refusal = apply_change(&empty_dashboard(), &Change::Remove { id: "x".into() }, &Actor::user(), 1).unwrap_err();
        assert_eq!(serde_json::to_value(refusal).unwrap(), json!({ "code": "unknownCard", "detail": "card x not found" }));
        assert_eq!(Refusal::ReadOnly(ReadOnlyCause::Off).code(), "readOnly");
    }
}
