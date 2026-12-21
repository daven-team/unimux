//! Commands of the `catalog` domain (catalog:* and skills:*): owned by plan 09 (catalog and MCP).

use std::sync::Arc;

use unimux_ipc::RouterBuilder;

use crate::context::AppContext;

pub fn register(_r: &mut RouterBuilder, _ctx: &Arc<AppContext>) {}
