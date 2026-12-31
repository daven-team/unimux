//! The voice of this build.

use std::path::PathBuf;
use std::sync::Arc;

use crate::Voice;
use crate::none::{NoEngine, NoShelf};
use crate::remote::Remote;
use crate::shelf::{DiskShelf, Source};

/// The program ends by itself after this long without a session, and gives back all its memory. Long enough for the next
/// sentence of somebody who dictates one after another; to load the models again takes 0.3 s, or 3 s for a big one.
const IDLE_MS: u64 = 30 * 1000;

/// `models`: the folder of the models, which may not be there yet. `helper`: where the program `unimux-voice` lies; without it
/// there is no voice. Starts nothing and reads next to nothing.
pub fn system(models: PathBuf, helper: PathBuf) -> Voice {
    if !helper.is_file() {
        return (Arc::new(NoShelf), Arc::new(NoEngine));
    }
    let args = vec!["--folder".into(), models.clone().into(), "--idle-ms".into(), IDLE_MS.to_string().into()];
    let (shelf, engine) = pair(DiskShelf::new(models, Source::default()), |shelf| Remote::new(helper, args, shelf));
    (shelf, engine)
}

/// The shelf asks the engine before files go that it may have open.
pub(crate) fn pair(shelf: Arc<DiskShelf>, engine: impl FnOnce(Arc<DiskShelf>) -> Remote) -> (Arc<DiskShelf>, Arc<Remote>) {
    let engine = Arc::new(engine(shelf.clone()));
    let weak = Arc::downgrade(&engine);
    shelf.ask_before_removal(Box::new(move |pack| weak.upgrade().map_or(Ok(()), |engine| engine.let_go(pack))));
    (shelf, engine)
}
