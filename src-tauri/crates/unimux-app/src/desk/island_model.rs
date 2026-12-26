//! What the island shows. Nothing yet: it comes with its own track.

use super::life::Spotted;
use super::service::{Deed, Facts};
use super::view::{IslandView, IslandWord};

/// `None`: no island. `spot`: whether its place is free. The number of the view is given later.
pub fn view(_facts: &Facts, _spot: Spotted) -> Option<IslandView> {
    None
}

/// Whether it would show something if its place were free or no window of unimux were in front: then the windows of other
/// programs are watched.
pub fn waits(_facts: &Facts) -> bool {
    false
}

/// What the user did there.
pub fn act(_facts: &Facts, _word: IslandWord) -> Option<Deed> {
    None
}
