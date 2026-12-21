//! Commands of the `providers` domain (providers:*): owned by plan 04 (providers).

use std::sync::Arc;

use unimux_ipc::RouterBuilder;

use crate::context::AppContext;

pub fn register(_r: &mut RouterBuilder, _ctx: &Arc<AppContext>) {}
