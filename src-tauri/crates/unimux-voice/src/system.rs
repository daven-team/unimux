//! The voice of this build.

use std::path::PathBuf;
use std::sync::Arc;

use crate::Voice;
use crate::none::{NoEngine, NoShelf};

/// `models`: the folder of the models, which may not be there yet. `helper`: where the program `unimux-voice` lies; without it
/// there is no voice. Starts nothing and reads next to nothing.
pub fn system(_models: PathBuf, _helper: PathBuf) -> Voice {
    (Arc::new(NoShelf), Arc::new(NoEngine))
}
