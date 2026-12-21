//! Commands of the `dashboard` domain (dashboard:*): owned by plan 11 (dashboard).

use std::sync::Arc;

use unimux_ipc::RouterBuilder;

use crate::context::AppContext;

pub fn register(_r: &mut RouterBuilder, _ctx: &Arc<AppContext>) {}
