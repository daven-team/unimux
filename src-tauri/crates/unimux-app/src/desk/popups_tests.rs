use std::sync::Arc;

use parking_lot::Mutex;

use super::super::island_model::tests::{Lab, cell};
use super::*;

/// The notifications of one run beside an island: `loud` and `quiet` in the order they came.
struct Desk {
    lab: Lab,
    popups: Popups,
    came: Arc<Mutex<Vec<&'static str>>>,
    scene: Scene,
}

impl Desk {
    fn new() -> Self {
        let scene = Scene { may_show: true, is_shown: true, ..Scene::default() };
        Desk { lab: Lab::new(), popups: Popups::default(), came: Arc::default(), scene }
    }
    fn offer(&mut self, class: Class) {
        let came = self.came.clone();
        let show = move |quiet: bool| came.lock().push(if quiet { "quiet" } else { "loud" });
        let sources = vec![Source::Cell("c".into())];
        self.popups.offer(Offer { class, sources, show: Box::new(show) }, self.lab.facts.now);
    }
    /// The time goes on, second by second.
    fn go(&mut self, seconds: i64) -> Vec<&'static str> {
        for _ in 0..=seconds {
            self.lab.facts.is_in_front = self.scene.is_in_front;
            self.lab.round(self.scene.is_shown);
            let now = self.lab.facts.now;
            self.popups.round(now, self.scene, &mut self.lab.island);
            self.lab.facts.now += 1_000;
        }
        std::mem::take(&mut *self.came.lock())
    }
    /// A cell worked, and now it waits with `reason`.
    fn waits(&mut self, reason: Option<&str>) {
        self.lab.facts.clis = vec![cell("working", None)];
        self.lab.follow();
        self.go(3);
        self.lab.facts.clis = vec![cell("waiting", reason)];
        self.lab.follow();
    }
}

#[test]
fn a_user_at_the_computer_sees_the_island_and_no_popup() {
    let mut desk = Desk::new();
    desk.waits(Some("attention"));
    desk.offer(Class::Asks);
    assert!(desk.go(60).is_empty());
    // The pointer on it is as good as reading it.
    desk.lab.hover(true);
    desk.go(1);
    desk.lab.hover(false);
    desk.lab.facts.clis = vec![cell("working", None)];
    desk.lab.follow();
    assert!(desk.go(30).is_empty());
}

#[test]
fn a_user_who_is_away_gets_exactly_one_popup() {
    for shown_first in [0, 20] {
        let mut desk = Desk::new();
        desk.waits(Some("attention"));
        desk.scene.is_alone = shown_first == 0;
        desk.offer(Class::Asks);
        let before = desk.go(shown_first);
        desk.scene.is_alone = true;
        let after = desk.go(300);
        assert_eq!([before, after].concat(), ["loud"], "after {shown_first} s");
    }
}

/// It would read nothing of the island, and there is nothing to look at.
#[test]
fn a_screen_reader_gets_its_notification_at_once() {
    let mut desk = Desk::new();
    desk.scene.has_reader = true;
    desk.waits(Some("attention"));
    desk.offer(Class::Asks);
    assert_eq!(desk.go(0), ["loud"]);
}

#[test]
fn an_answer_nobody_looked_at_goes_quietly_into_the_centre() {
    let mut desk = Desk::new();
    desk.waits(None);
    desk.offer(Class::Ready);
    assert!(desk.go(7).is_empty(), "it stands on the island");
    // Then small with its sign, until somebody saw it, and ten minutes at most.
    assert!(desk.go(580).is_empty());
    assert_eq!(desk.go(30), ["quiet"]);
}

#[test]
fn whoever_comes_to_unimux_needs_no_notification() {
    let mut desk = Desk::new();
    desk.waits(None);
    desk.offer(Class::Ready);
    assert!(desk.go(4).is_empty());
    // It has the display of the island, which is gone.
    (desk.scene.is_in_front, desk.scene.may_show, desk.scene.is_shown) = (true, false, false);
    assert!(desk.go(30).is_empty());
}

/// On two displays unimux fills one, and the island of the other tells it: in front it silences nothing.
#[test]
fn unimux_in_front_is_no_answer_while_an_island_tells_it() {
    let mut desk = Desk::new();
    desk.waits(Some("attention"));
    desk.scene.is_in_front = true;
    desk.offer(Class::Asks);
    assert!(desk.go(30).is_empty(), "the island has it");
    desk.scene.is_alone = true;
    assert_eq!(desk.go(2), ["loud"], "and it was not taken for seen");
}

#[test]
fn without_an_island_it_pops_up_as_ever() {
    type Case = (&'static str, fn(&mut Desk));
    let cases: [Case; 2] = [
        ("off, hidden, a full screen, a dead page", |desk| desk.scene.may_show = false),
        ("its window does not come", |desk| desk.scene.is_shown = false),
    ];
    for (name, change) in cases {
        let mut desk = Desk::new();
        desk.waits(Some("attention"));
        change(&mut desk);
        desk.offer(Class::Asks);
        assert_eq!(desk.go(30), ["loud"], "{name}");
    }
}

#[test]
fn what_a_popup_told_is_not_told_once_more() {
    let mut desk = Desk::new();
    desk.waits(None);
    desk.scene.may_show = false;
    desk.scene.is_shown = false;
    desk.offer(Class::Ready);
    assert_eq!(desk.go(1), ["loud"]);
    desk.scene = Scene { may_show: true, is_shown: true, ..Scene::default() };
    let view = desk.lab.round(true).unwrap();
    assert!(view.title.is_empty() && view.faces[0].sign.is_some(), "small, with its sign: {view:?}");
}

#[test]
fn an_island_that_cannot_go_on_hands_it_over() {
    let run = |reason, class, seconds| {
        let mut desk = Desk::new();
        desk.waits(reason);
        desk.offer(class);
        assert!(desk.go(seconds).is_empty());
        desk.scene.may_show = false;
        desk.go(5)
    };
    assert_eq!(run(None, Class::Ready, 2), ["loud"], "hardly seen");
    assert_eq!(run(Some("error"), Class::Failed, 20), ["quiet"], "it was there to be seen");
    assert_eq!(run(Some("attention"), Class::Asks, 20), ["loud"], "it still waits, and nothing shows it any more");
}

#[test]
fn a_question_that_is_over_before_anybody_saw_it_needs_nobody() {
    let mut desk = Desk::new();
    desk.waits(Some("attention"));
    desk.lab.facts.clis = vec![cell("working", None)];
    desk.lab.follow();
    desk.offer(Class::Asks);
    assert!(desk.go(30).is_empty());
}
