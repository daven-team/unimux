//! Commands of the `chat` domain (chat:*): owned by plan 05 (agent backend); plans 06 and 10 implement the channels marked for them.

use std::sync::Arc;

use unimux_ipc::RouterBuilder;

use crate::context::AppContext;

pub fn register(_r: &mut RouterBuilder, _ctx: &Arc<AppContext>) {}
