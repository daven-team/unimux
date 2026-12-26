//! What the dock shows. Nothing yet: the agents come with their own track.

use super::life::Spotted;
use super::service::{Deed, Facts};
use super::view::{DockView, DockWord};

/// `None`: no dock. `spot`: whether its place is free.
pub fn view(_facts: &Facts, _spot: Spotted) -> Option<DockView> {
    None
}

/// What the user did there.
pub fn act(_facts: &Facts, _word: DockWord) -> Option<Deed> {
    None
}
