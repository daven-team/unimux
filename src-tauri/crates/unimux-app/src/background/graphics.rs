//! The graphics process of the browser that keeps ending: after a few times unimux writes that its next start does without the
//! graphics card, and offers that start. It never restarts by itself.

use std::collections::VecDeque;
use std::sync::Arc;

use serde_json::json;

use crate::context::AppContext;

/// So many ends within so many ms are trouble.
const TROUBLE: [(usize, u64); 2] = [(3, 60_000), (6, 30 * 60_000)];

#[derive(Debug, Default)]
pub struct Exits(VecDeque<u64>);

impl Exits {
    /// One more end at `now`; true when there were too many.
    pub fn add(&mut self, now: u64) -> bool {
        self.0.push_back(now);
        let within = |ms: u64| self.0.iter().filter(|at| now.saturating_sub(**at) < ms).count();
        let is_trouble = TROUBLE.into_iter().any(|(count, ms)| within(ms) >= count);
        let longest = TROUBLE.map(|(_, ms)| ms).into_iter().max().unwrap_or_default();
        self.0.retain(|at| now.saturating_sub(*at) < longest);
        is_trouble
    }
}

pub fn exited(ctx: &Arc<AppContext>, exit_code: i32) {
    ctx.crash.warn(&format!("webview graphics process gone (exit code {exit_code})"));
    let is_trouble = ctx.background.exits.lock().add(unimux_core::time::now_ms().max(0) as u64);
    if !is_trouble || ctx.lifecycle.is_quitting() {
        return;
    }
    let ctx = ctx.clone();
    // Not on the thread of the windows: it writes a file.
    std::thread::spawn(move || {
        if ctx.desk.store.behaviour().graphics.as_deref() == Some("off") {
            return;
        }
        match ctx.desk.store.set(&json!({ "graphics": "off" })) {
            Ok(_) => {
                ctx.crash.warn("the next start does without the graphics card");
                super::offer_restart(
                    &ctx,
                    "Karta graficzna sprawia kłopoty. Po ponownym uruchomieniu unimux obejdzie się bez niej.",
                );
            }
            Err(e) => ctx.crash.warn(&e),
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    const MINUTE: u64 = 60_000;

    #[test]
    fn three_in_a_minute_or_six_in_half_an_hour_are_trouble() {
        let trouble = |times: &[u64]| {
            let mut exits = Exits::default();
            times.iter().map(|at| exits.add(*at)).collect::<Vec<_>>()
        };
        assert_eq!(trouble(&[0, 20_000, 59_000]), [false, false, true]);
        assert_eq!(trouble(&[0, 20_000, 60_000]), [false; 3], "the first is a minute old");
        assert_eq!(trouble(&[0, 5, 10, 15, 20, 25].map(|m| m * MINUTE)), [false, false, false, false, false, true]);
        assert_eq!(trouble(&[0, 7, 14, 21, 28, 35].map(|m| m * MINUTE)), [false; 6]);
    }

    #[tokio::test]
    async fn trouble_is_written_once_and_offers_a_restart_that_nobody_has_to_take() {
        let (_dir, ctx, _router) = crate::cells::test_ctx_with(
            unimux_core::dev_overrides::DevOverrides { offscreen: true, ..Default::default() },
            json!({ "projects": [], "settings": { "language": "pl" } }),
        );
        let toasts = || ctx.os.get().unwrap().recorder.as_ref().unwrap().toasts();
        for _ in 0..5 {
            exited(&ctx, 1);
        }
        crate::dashboard::tests::wait_for("offer", || (!toasts().is_empty()).then_some(())).await;
        assert_eq!(ctx.desk.store.behaviour().graphics.as_deref(), Some("off"));
        assert_eq!(toasts().len(), 1);
        assert_eq!(toasts()[0]["actions"], json!(["Uruchom ponownie"]));
        assert!(!ctx.lifecycle.is_quitting());
        ctx.saver.stop();
    }
}
