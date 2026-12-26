//! What an agent gets of the pictures of a message: the reading of one, and the way of a message with one through a thread.
use std::path::Path;
use std::sync::Arc;

use futures::FutureExt;
use futures::future::BoxFuture;

use super::super::header::tests::png_of;
use super::super::{MediaOwner, NewMedia};
use super::*;
use crate::adapter::{AdapterCaps, SendMode};
use crate::event::{MediaOrigin, QueuedMessage, ThreadEvent, TurnOrigin, TurnStatus};
use crate::ids::MediaId;
use crate::orchestration::{HandOut, SendDecision, SendInterceptor};
use crate::testing::{Harness, ScriptStep, harness, input};
use crate::thread::{ChatThread, StartThreadRequest, ThreadStatus};

/// A picture of the thread that never was a file.
fn pasted(h: &Harness, thread: &ThreadId, name: &str, width: u32) -> Attachment {
    let new = NewMedia::picture(name, MediaOrigin::User);
    let media = h.svc.media().add_bytes(&MediaOwner::from(thread), &png_of(width, 2, 8, &[]), new).unwrap();
    Attachment { kind: AttachmentKind::Image, path: name.into(), mime: None, media: Some(media), small: None, copy: None }
}

fn message(text: &str, attachment: Attachment) -> UserInput {
    UserInput { text: text.into(), attachments: vec![attachment] }
}

fn queue(h: &Harness, thread: &ThreadId) -> Vec<QueuedMessage> {
    let queue = |e| if let ThreadEvent::QueueChanged { items } = e { Some(items) } else { None };
    h.events(thread).into_iter().rev().find_map(queue).unwrap_or_default()
}

fn blind() -> Harness {
    harness(AdapterCaps { images: Some(false), ..AdapterCaps::all() })
}

#[tokio::test]
async fn the_adapter_gets_the_copy_and_nobody_else_hears_where_it_lies() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    let mut picture = pasted(&h, &t, "shot.png", 3);
    let owner = MediaOwner::from(&t);
    let copy_of = |media: &ChatMedia| h.svc.media().get(&owner, &media.id).unwrap().path;
    let whole = copy_of(picture.media.as_ref().unwrap());
    h.svc.send(&t, message("look", picture.clone()), SendMode::Queue).await.unwrap();
    h.until(|h| !h.factory.inputs().is_empty()).await;
    assert_eq!(h.factory.inputs()[0].attachments[0].copy, whole);
    assert!(whole.is_some());

    // The smaller one goes to the agent, the chat keeps both. The same way into a running turn.
    picture.small = pasted(&h, &t, "shot.png", 2).media;
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&t, input("work"), SendMode::Queue).await.unwrap();
    h.until(|h| h.factory.inputs().len() > 1).await;
    h.svc.send(&t, message("and this", picture.clone()), SendMode::Steer).await.unwrap();
    h.until(|h| h.factory.inputs().len() > 2).await;
    let steered = &h.factory.inputs()[2].attachments[0];
    assert_eq!(steered.copy, copy_of(picture.small.as_ref().unwrap()));
    assert_ne!(steered.copy, whole);
    let shown = serde_json::to_string(&h.events(&t)).unwrap();
    assert!(
        shown.contains("shot.png") && !shown.contains("\"copy\"") && !shown.contains("media\\\\") && !shown.contains("media/"),
        "{shown}"
    );
}

#[tokio::test]
async fn a_picture_that_is_gone_ends_the_turn_with_the_reason() {
    let h = harness(AdapterCaps::all());
    let t = h.started_thread().await.id;
    let picture = pasted(&h, &t, "shot.png", 3);
    h.svc.media().remove_all(&MediaOwner::from(&t)).unwrap();
    h.svc.send(&t, message("look", picture.clone()), SendMode::Queue).await.unwrap();
    let told = |e: &ThreadEvent| {
        matches!(e, ThreadEvent::TurnEnded { status: TurnStatus::Failed { message, .. }, .. }
            if message == PICTURE_GONE)
    };
    h.until(|h| h.events(&t).iter().any(told)).await;
    assert!(h.factory.inputs().is_empty());
    assert!(h.events(&t).iter().any(told), "{:?}", h.events(&t));

    // One that still has its file goes out from there.
    let file = h.dir.path().join("a.png");
    std::fs::write(&file, png_of(3, 2, 8, &[])).unwrap();
    let mut dropped = picture;
    dropped.path = file.to_string_lossy().into_owned();
    dropped.media.as_mut().unwrap().source_path = Some(dropped.path.clone());
    h.svc.send(&t, message("look", dropped), SendMode::Queue).await.unwrap();
    h.until(|h| !h.factory.inputs().is_empty()).await;
    assert_eq!(h.factory.inputs()[0].attachments[0].copy, None);
}

#[tokio::test]
async fn a_message_with_a_picture_the_agent_cannot_see_waits_for_the_user() {
    let h = blind();
    let t = h.started_thread().await.id;
    h.svc.set_visible("main", Some(t.clone()));
    let picture = pasted(&h, &t, "shot.png", 3);
    h.svc.send(&t, message("look", picture.clone()), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls(), ["start"]);
    let waits = queue(&h, &t);
    assert_eq!((waits.len(), waits[0].text.as_str()), (1, "look"));
    // The next one does not wait for it, and "send now" says why it stays.
    h.svc.send(&t, input("next"), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert_eq!(h.calls(), ["start", "send:queue:next"]);
    let refused = h.svc.send_queued(&t, waits[0].id.clone()).await.unwrap_err();
    assert_eq!(refused.key.as_deref(), Some(NO_PICTURES));
    // Into a running turn neither.
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&t, input("work"), SendMode::Queue).await.unwrap();
    h.svc.send(&t, message("also", picture), SendMode::Steer).await.unwrap();
    h.settle().await;
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(h.calls().len(), 3, "{:?}", h.calls());
    // Without the picture it goes.
    let mut items = queue(&h, &t);
    assert_eq!(items.len(), 2);
    items.iter_mut().for_each(|m| m.attachments.clear());
    h.svc.set_queue(&t, items).await.unwrap();
    h.settle().await;
    let mut sent = h.calls()[3..].to_vec();
    sent.sort();
    assert_eq!(sent, ["send:queue:also", "send:queue:look"]);
}

#[tokio::test]
async fn trying_again_keeps_the_picture_and_waits_once_when_the_agent_cannot_see_it() {
    // The turn failed on another model, or the thread went on with an agent without eyes.
    for sees in [true, false] {
        let h = if sees { harness(AdapterCaps::all()) } else { blind() };
        h.factory.push_turn(vec![ScriptStep::EndTurn(TurnStatus::Failed {
            kind: crate::event::FailKind::Provider,
            message: "overloaded".into(),
            model_refused: false,
        })]);
        let t = h.started_thread().await.id;
        h.svc.send(&t, input("hello"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let again = message("look", pasted(&h, &t, "shot.png", 3));
        let turn = crate::ids::TurnId::of(&t, 1);
        h.svc.go_on(&t, turn.clone(), again.clone()).await.unwrap();
        h.settle().await;
        if sees {
            let sent = &h.factory.inputs()[1];
            assert!(sent.text == "look" && sent.attachments[0].copy.is_some(), "{sent:?}");
            continue;
        }
        let refused = h.svc.go_on(&t, turn, again.clone()).await.unwrap_err();
        assert_eq!(refused.key.as_deref(), Some(NO_PICTURES));
        let waits = queue(&h, &t);
        assert_eq!((waits.len(), &waits[0].unseen), (1, &vec![id_of(&again.attachments[0])]));
        assert!(h.thread(&t).needs_you);
        assert_eq!(h.calls(), ["start", "send:queue:hello"]);
    }
}

fn id_of(picture: &Attachment) -> MediaId {
    picture.media.as_ref().unwrap().id.clone()
}

#[tokio::test]
async fn a_held_message_tells_the_user_until_it_is_changed() {
    let h = blind();
    let t = h.started_thread().await.id;
    let picture = pasted(&h, &t, "shot.png", 3);
    h.svc.send(&t, message("look", picture.clone()), SendMode::Queue).await.unwrap();
    h.settle().await;
    let thread = h.thread(&t);
    assert_eq!((thread.needs_you, thread.status), (true, ThreadStatus::Idle));
    let is_told = |e: &ThreadEvent| matches!(e, ThreadEvent::Notice { key, .. } if key == NO_PICTURES);
    assert!(h.events(&t).iter().any(is_told));
    let mut items = queue(&h, &t);
    assert_eq!(items[0].unseen, [id_of(&picture)]);
    items[0].attachments.clear();
    h.svc.set_queue(&t, items).await.unwrap();
    h.settle().await;
    assert!(!h.thread(&t).needs_you);
    assert_eq!(h.calls(), ["start", "send:queue:look"]);
}

#[tokio::test]
async fn a_dropped_picture_whose_file_is_gone_is_named_as_unseen() {
    let h = blind();
    let t = h.started_thread().await.id;
    h.svc.send(&t, input("hello"), SendMode::Queue).await.unwrap();
    h.settle().await;
    let file = h.dir.path().join("a.png");
    std::fs::write(&file, b"x").unwrap();
    let mut dropped = pasted(&h, &t, "a.png", 3);
    dropped.media.as_mut().unwrap().source_path = Some(file.to_string_lossy().into_owned());
    h.factory.push_turn(vec![ScriptStep::Hold]);
    h.svc.send(&t, input("work"), SendMode::Queue).await.unwrap();
    h.settle().await;
    h.svc.send(&t, message("look", dropped.clone()), SendMode::Queue).await.unwrap();
    h.settle().await;
    assert!(queue(&h, &t)[0].unseen.is_empty(), "its path is enough");
    std::fs::remove_file(&file).unwrap();
    h.factory.release_hold(TurnStatus::Completed);
    h.settle().await;
    assert_eq!(queue(&h, &t)[0].unseen, [id_of(&dropped)]);
    assert!(h.thread(&t).needs_you);
}

/// Takes what begins with a mention out of the queue, and lets every message through before.
struct Members(Arc<parking_lot::Mutex<Vec<UserInput>>>);

impl SendInterceptor for Members {
    fn intercept(&self, _: &ChatThread, _: &UserInput) -> BoxFuture<'static, SendDecision> {
        std::future::ready(SendDecision::Continue).boxed()
    }

    fn hand_out(&self, _: &ChatThread, input: &UserInput) -> Option<HandOut> {
        let (got, input) = (self.0.clone(), input.clone());
        input.text.starts_with('@').then(|| {
            Box::new(move || {
                got.lock().push(input);
                std::future::ready(()).boxed()
            }) as HandOut
        })
    }
}

#[tokio::test]
async fn a_lead_that_sees_nothing_keeps_no_picture_from_a_member() {
    for now in [false, true] {
        let h = blind();
        let got = Arc::new(parking_lot::Mutex::new(Vec::new()));
        h.svc.set_interceptor(Arc::new(Members(got.clone())));
        let request = StartThreadRequest {
            project_id: "p1".into(),
            provider: Some(crate::testing::pid("claude")),
            channel_id: Some("c".into()),
            ..Default::default()
        };
        let t = h.svc.start(request).await.unwrap().id;
        h.svc.set_visible("main", Some(t.clone()));
        h.factory.push_turn(vec![ScriptStep::Hold]);
        h.svc.send(&t, input("work"), SendMode::Queue).await.unwrap();
        h.settle().await;
        let picture = pasted(&h, &t, "shot.png", 3);
        h.svc.send(&t, message("for the lead", picture.clone()), SendMode::Queue).await.unwrap();
        h.svc.send(&t, message("@member look", picture.clone()), SendMode::Queue).await.unwrap();
        h.settle().await;
        let items = queue(&h, &t);
        assert_eq!((&items[0].unseen[..], &items[1].unseen[..]), (&[id_of(&picture)][..], &[][..]));
        if now {
            h.svc.send_queued(&t, items[1].id.clone()).await.unwrap();
        } else {
            h.factory.release_hold(TurnStatus::Completed);
        }
        h.settle().await;
        let handed = got.lock().clone();
        assert_eq!(
            (handed.len(), handed[0].text.as_str(), id_of(&handed[0].attachments[0])),
            (1, "@member look", id_of(&picture))
        );
        let left: Vec<String> = queue(&h, &t).into_iter().map(|m| m.text).collect();
        assert_eq!(left, ["for the lead"], "now: {now}");
        assert_eq!(h.calls(), ["start", "send:queue:work"]);
    }
}

#[tokio::test]
async fn an_automation_goes_on_without_the_picture_and_says_so() {
    let h = blind();
    let t = h.started_thread().await.id;
    let picture = pasted(&h, &t, "shot.png", 3);
    h.svc.send_as(&t, message("task", picture), SendMode::Queue, TurnOrigin::Conductor).await.unwrap();
    h.settle().await;
    let got = &h.factory.inputs()[0];
    assert!(got.attachments.is_empty() && got.text.starts_with("task\n\n(") && got.text.contains("shot.png"), "{}", got.text);
}

#[test]
fn a_picture_is_read_as_what_its_bytes_say() {
    let dir = tempfile::tempdir().unwrap();
    let write = |name: &str, bytes: &[u8]| {
        std::fs::write(dir.path().join(name), bytes).unwrap();
        Attachment { kind: AttachmentKind::Image, path: name.into(), mime: None, media: None, small: None, copy: None }
    };
    let png = write("a.jpg", &png_of(3, 2, 8, &[]));
    assert_eq!(read_picture(&png, dir.path()).unwrap().mime, "image/png");
    assert_eq!(picture_path(&png, dir.path()).unwrap(), dir.path().join("a.jpg"));
    let mut large = png_of(3, 2, 8, &[]);
    large.resize(AGENT_PICTURE_BYTES as usize + 1, 0);
    let gone = Attachment { path: "none.png".into(), ..png };
    for (attachment, key) in
        [(write("large.png", &large), PICTURE_TOO_LARGE), (write("b.png", b"text"), PICTURE_UNREADABLE), (gone, PICTURE_GONE)]
    {
        let refused = [read_picture(&attachment, dir.path()).err(), picture_path(&attachment, dir.path()).err()];
        for e in refused {
            let e = e.unwrap();
            assert_eq!(e.key.as_deref(), Some(key));
            assert!(!e.message.contains(&*Path::new(dir.path()).to_string_lossy()), "{}", e.message);
        }
    }
}
