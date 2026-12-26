//! Commands of the `state` domain (F9): `state:load`, `state:snapshot`, `state:edit`, `state:flush`. The broadcast
//! (`state:changed`) is wired in context.rs; the controller owns the state.

use std::sync::Arc;

use serde_json::Value;
use unimux_ipc::{Events, RouterBuilder, Scope};
use unimux_state::store::Saver;

use crate::context::AppContext;

/// `state:unsaved(true)` when the state could not be written to the disk: the change counts, but would be gone after a
/// restart. The saver goes on trying; `false` once it is saved.
pub fn tell_unsaved(saver: &Saver, events: &Arc<Events>) {
    let events = events.clone();
    saver.on_unsaved(move |is_unsaved| events.emit(Scope::Broadcast, "state:unsaved", vec![Value::Bool(is_unsaved)]));
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    let c = ctx.clone();
    r.invoke("state:load", move |_call| {
        let c = c.clone();
        async move { Ok((*c.state.get()).clone()) }
    });

    let c = ctx.clone();
    r.invoke("state:snapshot", move |_call| {
        let c = c.clone();
        async move {
            // The windows hear a waiting batched change first, so the snapshot never runs ahead of a patch they get later.
            c.broadcaster.flush();
            Ok(c.state.snapshot().to_json())
        }
    });

    // `applyStateEdit(edit)`: {id, base, next} (pruned by the renderer) merged into the latest state; answers the ack.
    let c = ctx.clone();
    r.invoke("state:edit", move |call| {
        let c = c.clone();
        async move {
            let edit = call.arg(0);
            let id = edit.get("id").and_then(Value::as_str).ok_or_else(|| call.fail("state:edit without an id"))?;
            let base = edit.get("base").ok_or_else(|| call.fail("state:edit without a base"))?;
            let next = edit.get("next").ok_or_else(|| call.fail("state:edit without a next"))?;
            c.state.apply_edit(id, base, next).map_err(|e| call.fail(e))
        }
    });

    // Writes what waits now; false when it could not be written.
    let c = ctx.clone();
    r.invoke("state:flush", move |call| {
        let saver = c.saver.clone();
        async move {
            let is_saved = tokio::task::spawn_blocking(move || saver.flush()).await;
            is_saved.map(Value::Bool).map_err(|e| call.fail(e.to_string()))
        }
    });
}

#[cfg(test)]
mod tests {
    use serde_json::json;
    use unimux_ipc::{Call, Caller, Reply};
    use unimux_state::Platform;

    use super::*;
    use crate::cells::test_ctx;
    use crate::dashboard::tests::Seen;

    #[test]
    fn a_state_that_cannot_be_written_is_told_and_can_be_written_again() {
        let (dir, ctx, router) = test_ctx(unimux_state::normalize::state::default_state(Platform::Win32));
        let seen = Arc::new(Seen::default());
        tell_unsaved(&ctx.saver, &Arc::new(Events::new(seen.clone())));
        let call = |channel: &str, args: Vec<Value>| {
            let call = Call::new(channel, Caller::new("main", "http://tauri.localhost/index.html"), args);
            match tauri::async_runtime::block_on(router.invoke(call)).unwrap() {
                Reply::Json(answer) => answer,
                _ => panic!("not JSON"),
            }
        };
        // A folder with something in it stands where the file goes.
        let file = dir.path().join("state.json");
        std::fs::create_dir_all(file.join("x")).unwrap();
        let ack = call(
            "state:edit",
            vec![json!({ "id": "e", "base": { "settings": {} }, "next": { "settings": { "fontSize": 20 } } })],
        );
        assert!(ack["revision"].is_number(), "the edit itself is taken: {ack}");
        assert_eq!(call("state:flush", vec![]), json!(false));
        assert!(seen.of("state:unsaved").contains(&json!([true])));
        std::fs::remove_dir_all(&file).unwrap();
        assert_eq!(call("state:flush", vec![]), json!(true));
        assert_eq!(seen.of("state:unsaved").last(), Some(&json!([false])));
        let saved: Value = serde_json::from_slice(&std::fs::read(&file).unwrap()).unwrap();
        assert_eq!(saved["settings"]["fontSize"], json!(20));
        ctx.saver.stop();
    }
}
