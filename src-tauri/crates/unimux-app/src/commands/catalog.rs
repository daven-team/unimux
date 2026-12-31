//! Commands of the `catalog` domain (catalog:* and skills:*): owned by plan 09 (catalog and MCP).
//!
//! AD-1.3: the agent definitions (`src/shared/catalog.ts`). Everything but `catalog:list` answers a `CatalogResult`.
//! AD-2.3: the skills (`src/shared/skills.ts`), the same way but for `skills:list`; the copies for the other CLIs follow every
//! change. `catalog:changed` and `skills:changed` go to every window after a change here and after one found on disk.

use std::path::Path;
use std::sync::{Arc, Weak};

use serde::Deserialize;
use serde_json::{Value, json};
use unimux_catalog::{AgentDefinition, AgentEntry, AgentScope, Bin, CatalogError, CatalogStore, SkillEntry};
use unimux_ipc::{Call, IpcError, RouterBuilder};

use crate::catalog_wiring::{
    emit_changed, ensure_catalog, follow_changes, forget_prefs, lock_file, refresh, refresh_skills, resolve_launch, sync_skills,
};
use crate::context::AppContext;

/// Runs `f` on the blocking pool: it reads and writes files.
async fn run(
    ctx: &Weak<AppContext>,
    call: &Call,
    f: impl FnOnce(&Arc<AppContext>) -> Value + Send + 'static,
) -> Result<Value, IpcError> {
    let ctx = ctx.upgrade().ok_or_else(|| call.fail("The app is closing."))?;
    tokio::task::spawn_blocking(move || f(&ctx)).await.map_err(|_| call.fail("the agent catalog stopped"))
}

/// A `CatalogResult` with the fields of `value`.
fn answer(result: Result<Value, CatalogError>) -> Value {
    match result {
        Ok(mut value) => {
            value["ok"] = json!(true);
            value
        }
        Err(e) if e.problems.is_empty() => json!({ "ok": false, "code": e.code }),
        Err(e) => json!({ "ok": false, "code": e.code, "problems": e.problems }),
    }
}

fn entry(entry: AgentEntry) -> Value {
    json!({ "entry": entry })
}

/// Runs `f` and tells the windows when it changed something.
fn change(ctx: &Arc<AppContext>, f: impl FnOnce(&CatalogStore) -> Result<Value, CatalogError>) -> Value {
    let result = f(&ensure_catalog(ctx));
    if result.is_ok() {
        emit_changed(ctx);
    }
    answer(result)
}

/// Deletes with `delete`: to the bin of the system, or for good once the user agreed to that.
pub(crate) fn with_bin<T>(
    ctx: &AppContext,
    for_good: bool,
    delete: impl FnOnce(Option<Bin>) -> Result<T, CatalogError>,
) -> Result<T, CatalogError> {
    let trash = super::files::trash_fn(ctx);
    let bin = move |path: &Path| trash(path.to_str().ok_or("not a readable path")?).map_err(|e| e.message);
    delete(if for_good { None } else { Some(&bin) })
}

/// [`change`] of a skill: its copies for the other CLIs follow, and the entry `f` made says how they are.
fn change_skill(ctx: &Arc<AppContext>, f: impl FnOnce(&CatalogStore) -> Result<Option<SkillEntry>, CatalogError>) -> Value {
    change(ctx, |store| {
        let made = f(store)?;
        sync_skills(ctx, store);
        Ok(made.map_or_else(
            || json!({}),
            |made| {
                let entry = store.read_skill(&made.skill_ref).map_or(made, |(entry, _)| entry);
                json!({ "entry": entry })
            },
        ))
    })
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
enum MirrorChoice {
    Overwrite,
    Keep,
}

/// A channel whose handler takes its arguments with `args` and then works on the blocking pool.
fn serve<F>(
    r: &mut RouterBuilder,
    ctx: &Arc<AppContext>,
    channel: &str,
    args: impl Fn(&Call) -> Result<F, IpcError> + Send + Sync + 'static,
) where
    F: FnOnce(&Arc<AppContext>) -> Value + Send + 'static,
{
    let weak = Arc::downgrade(ctx);
    r.invoke(channel, move |call| {
        let (weak, work) = (weak.clone(), args(&call));
        async move { run(&weak, &call, work?).await }
    });
}

fn register_skills(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    serve(r, ctx, "skills:list", |call| {
        let project: Option<String> = call.arg_as(0)?;
        Ok(move |ctx: &Arc<AppContext>| json!(refresh_skills(ctx).list_skills(project.as_deref())))
    });
    serve(r, ctx, "skills:read", |call| {
        let skill: String = call.arg_as(0)?;
        let found = |(entry, text)| json!({ "entry": entry, "text": text });
        Ok(move |ctx: &Arc<AppContext>| answer(ensure_catalog(ctx).read_skill(&skill).map(found)))
    });
    serve(r, ctx, "skills:save", |call| {
        let (skill, text, hash): (String, String, Option<String>) = (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
        Ok(move |ctx: &Arc<AppContext>| change_skill(ctx, |store| store.save_skill(&skill, &text, hash.as_deref()).map(Some)))
    });
    serve(r, ctx, "skills:setEnabled", |call| {
        let (skill, enabled): (String, bool) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(move |ctx: &Arc<AppContext>| change_skill(ctx, |store| store.set_skill_enabled(&skill, enabled).map(|()| None)))
    });
    serve(r, ctx, "skills:remove", |call| {
        let (skill, hash, for_good): (String, String, Option<bool>) = (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
        Ok(move |ctx: &Arc<AppContext>| {
            change_skill(ctx, |store| {
                with_bin(ctx, for_good == Some(true), |bin| store.delete_skill(&skill, &hash, bin)).map(|()| None)
            })
        })
    });
    serve(r, ctx, "skills:override", |call| {
        let (skill, project): (String, String) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(move |ctx: &Arc<AppContext>| change_skill(ctx, |store| store.override_skill_for_project(&skill, &project).map(Some)))
    });
    serve(r, ctx, "skills:extend", |call| {
        let (skill, name): (String, String) = (call.arg_as(0)?, call.arg_as(1)?);
        Ok(move |ctx: &Arc<AppContext>| change_skill(ctx, |store| store.extend_skill(&skill, &name).map(Some)))
    });
    serve(r, ctx, "skills:mirror", |call| {
        let (skill, provider, choice): (String, String, MirrorChoice) = (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
        let overwrite = matches!(choice, MirrorChoice::Overwrite);
        Ok(move |ctx: &Arc<AppContext>| {
            change(ctx, |store| store.resolve_mirror(&lock_file(ctx), &skill, &provider, overwrite).map(|()| json!({})))
        })
    });
}

pub fn register(r: &mut RouterBuilder, ctx: &Arc<AppContext>) {
    follow_changes(ctx);
    register_skills(r, ctx);

    let weak = Arc::downgrade(ctx);
    r.invoke("catalog:list", move |call| {
        let weak = weak.clone();
        async move {
            let project: Option<String> = call.arg_as(0)?;
            run(&weak, &call, move |ctx| json!(refresh(ctx).list_agents(project.as_deref()))).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("catalog:read", move |call| {
        let weak = weak.clone();
        async move {
            let agent: String = call.arg_as(0)?;
            run(&weak, &call, move |ctx| answer(ensure_catalog(ctx).read_agent(&agent).map(entry))).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("catalog:save", move |call| {
        let weak = weak.clone();
        async move {
            let (agent, def, hash): (String, AgentDefinition, Option<String>) =
                (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
            run(&weak, &call, move |ctx| change(ctx, |store| store.save_agent(&agent, &def, hash.as_deref()).map(entry))).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("catalog:remove", move |call| {
        let weak = weak.clone();
        async move {
            let (agent, hash, for_good): (String, String, Option<bool>) = (call.arg_as(0)?, call.arg_as(1)?, call.arg_as(2)?);
            let delete = move |ctx: &Arc<AppContext>| {
                change(ctx, |store| {
                    with_bin(ctx, for_good == Some(true), |bin| store.delete_agent(&agent, &hash, bin))?;
                    ctx.desk.agent_deleted(&agent);
                    forget_prefs(ctx, &agent);
                    Ok(json!({}))
                })
            };
            run(&weak, &call, delete).await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("catalog:duplicate", move |call| {
        let weak = weak.clone();
        async move {
            let (agent, name): (String, String) = (call.arg_as(0)?, call.arg_as(1)?);
            let (scope, project): (AgentScope, Option<String>) = (call.arg_as(2)?, call.arg_as(3)?);
            run(&weak, &call, move |ctx| {
                change(ctx, |store| store.duplicate_agent(&agent, &name, scope, project.as_deref()).map(entry))
            })
            .await
        }
    });

    let weak = Arc::downgrade(ctx);
    r.invoke("catalog:launchSpec", move |call| {
        let weak = weak.clone();
        async move {
            let (agent, project): (String, Option<String>) = (call.arg_as(0)?, call.arg_as(1)?);
            let read = move |ctx: &Arc<AppContext>| {
                answer(resolve_launch(ctx, &agent, project.as_deref()).map(|spec| json!({ "spec": spec })))
            };
            run(&weak, &call, read).await
        }
    });
}
