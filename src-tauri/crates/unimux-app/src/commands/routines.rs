//! Commands of the `routines` domain (routines:*, workflows:* and waits:*): owned by plan 10 (orchestration).

use std::sync::Arc;

use unimux_ipc::RouterBuilder;

use crate::context::AppContext;

pub fn register(_r: &mut RouterBuilder, _ctx: &Arc<AppContext>) {}
