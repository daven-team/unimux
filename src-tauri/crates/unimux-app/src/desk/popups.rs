//! One event, one signal: a notification of Windows about something the island shows waits here (plan, section 2.8). It pops
//! up when the island cannot show it or nobody is at the computer, goes quietly into the notification centre when the island
//! showed it and nobody looked, and is dropped when somebody did. Pure, with the clock of the caller.

use super::island_model::{Class, Island, Source};

/// Without a key or a click for so long nobody is there.
pub const IDLE_MS: i64 = 120_000;
/// The island has so long to show it.
const LATE_MS: i64 = 3_000;
/// What the island showed for so long was there to be seen.
const SEEN_MS: i64 = 8_000;

/// A notification that is ready to be shown.
pub struct Offer {
    pub class: Class,
    pub sources: Vec<Source>,
    /// `true`: without popping up.
    pub show: Box<dyn FnOnce(bool) + Send>,
}

/// What is true now.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub struct Scene {
    /// The island of some display is there and may tell news.
    pub may_show: bool,
    /// One is on its screen.
    pub is_shown: bool,
    /// Nobody typed or clicked for [`IDLE_MS`], or the computer is locked.
    pub is_alone: bool,
    /// A screen reader runs: it reads a notification out, and nothing about the island.
    pub has_reader: bool,
    /// A window of unimux has the keyboard.
    pub is_in_front: bool,
}

struct Held {
    offer: Offer,
    since: i64,
    shown_at: Option<i64>,
}

#[derive(Default)]
pub struct Popups(Vec<Held>);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum End {
    Keep,
    Drop,
    Loud,
    Quiet,
}

impl Popups {
    pub fn offer(&mut self, offer: Offer, now: i64) {
        self.0.push(Held { offer, since: now, shown_at: None });
    }

    /// Decides about every one that waits.
    pub fn round(&mut self, now: i64, scene: Scene, island: &mut Island) {
        for mut held in std::mem::take(&mut self.0) {
            let end = held.end(now, scene, island);
            if end == End::Loud {
                for source in &held.offer.sources {
                    island.was_told(source, held.offer.class);
                }
            }
            match end {
                End::Keep => self.0.push(held),
                End::Drop => {}
                End::Loud | End::Quiet => (held.offer.show)(end == End::Quiet),
            }
        }
    }

    /// When one of them is late. The rest comes with the times of the island and the looks at the desktop.
    pub fn due(&self, now: i64) -> Option<i64> {
        let late = |held: &Held| if held.shown_at.is_none() { held.since + LATE_MS } else { now + 1_000 };
        self.0.iter().map(late).min()
    }
}

impl Held {
    fn end(&mut self, now: i64, scene: Scene, island: &Island) -> End {
        let Offer { class, sources, .. } = &self.offer;
        let any = |is: &dyn Fn(&Source) -> bool| sources.iter().any(is);
        let all = |is: &dyn Fn(&Source) -> bool| sources.iter().all(is);
        let is_over = all(&|source| island.is_over(source, *class));
        if is_over && self.shown_at.is_none() {
            return End::Drop;
        }
        // Whoever sees unimux instead of the island came for it. In front on another display it says nothing.
        let came = scene.is_in_front && !scene.may_show;
        if self.shown_at.is_some() && (came || any(&|source| island.was_noticed(source, *class))) {
            return End::Drop;
        }
        if scene.is_alone || scene.has_reader {
            return End::Loud;
        }
        if !scene.may_show {
            let was_seen = self.shown_at.is_some_and(|at| now - at >= SEEN_MS);
            // A request that nobody shows any more still waits.
            let is_news_enough = was_seen && (is_over || *class != Class::Asks);
            return if is_news_enough { End::Quiet } else { End::Loud };
        }
        let says = scene.is_shown && any(&|source| island.says().contains(&(source.clone(), *class)));
        if says {
            self.shown_at.get_or_insert(now);
        }
        match self.shown_at {
            None if now - self.since >= LATE_MS => End::Loud,
            None => End::Keep,
            // Something more urgent may stand there for a while.
            Some(_) if says || any(&|source| island.is_news(source, *class)) => End::Keep,
            Some(_) => End::Quiet,
        }
    }
}

#[cfg(test)]
#[path = "popups_tests.rs"]
mod tests;
