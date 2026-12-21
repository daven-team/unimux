//! Commands of the `ledger` domain (ledger:*, the usage ledger): owned by plan 07 (usage).

use std::sync::Arc;

use unimux_ipc::RouterBuilder;

use crate::context::AppContext;

pub fn register(_r: &mut RouterBuilder, _ctx: &Arc<AppContext>) {}
