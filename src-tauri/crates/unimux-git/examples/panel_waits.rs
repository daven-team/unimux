//! What the Git panel waits for: the git processes and the time of its requests, without the app, in a repository made for it.
//!
//! `panel_waits prepare <folder> <worktrees>` makes the repository once, `panel_waits time|count <folder> <page> [git] [act]` goes
//! through the acts of the panel once and prints a line of JSON for each: the time, or the processes and how many of them ran one
//! after another until the changes showed (counted apart: git's trace takes time of its own).
//! `page` is the order the panel asks in: `old` (as in 1.2.8) or `new`. To compare two builds, start them in
//! turns in one run: a machine that builds something else is several times slower.

use std::collections::HashMap;
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::Arc;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::{Duration, Instant};

use serde_json::{Value, json};
use unimux_git::handler::handle_git;
use unimux_git::{Git, GitOptions};

static IDS: AtomicUsize = AtomicUsize::new(0);

fn env(lab: &Path) -> HashMap<OsString, OsString> {
    let mut env: HashMap<OsString, OsString> = std::env::vars_os().collect();
    env.insert("GIT_CONFIG_GLOBAL".into(), lab.join("global.gitconfig").into());
    env.insert("GIT_CONFIG_NOSYSTEM".into(), "1".into());
    env
}

fn sh(lab: &Path, cwd: &Path, args: &[&str]) {
    let out =
        unimux_exec::quiet("git").args(args).current_dir(cwd).env_clear().envs(env(lab)).stdin(Stdio::null()).output().unwrap();
    assert!(out.status.success(), "git {args:?}: {}", String::from_utf8_lossy(&out.stderr));
}

fn text(path: &Path) -> String {
    path.to_string_lossy().into_owned()
}

fn worktree(lab: &Path, n: usize) -> PathBuf {
    lab.join(format!("work-wt-{n}"))
}

fn prepare(lab: &Path, worktrees: usize) {
    std::fs::create_dir_all(lab).unwrap();
    std::fs::write(lab.join("global.gitconfig"), "[user]\n\tname = T\n\temail = t@example.com\n[init]\n\tdefaultBranch = main\n")
        .unwrap();
    let work = lab.join("work");
    std::fs::create_dir_all(&work).unwrap();
    sh(lab, lab, &["init", "-q", "--bare", "-b", "main", "there.git"]);
    sh(lab, &work, &["init", "-q", "-b", "main", "."]);
    for i in 0..400 {
        let folder = work.join(format!("d{}", i % 20));
        std::fs::create_dir_all(&folder).unwrap();
        std::fs::write(folder.join(format!("f{i}.txt")), format!("{i}\n")).unwrap();
    }
    sh(lab, &work, &["add", "."]);
    sh(lab, &work, &["commit", "-q", "-m", "first"]);
    for i in 0..60 {
        sh(lab, &work, &["commit", "-q", "--allow-empty", "-m", &format!("commit {i}")]);
    }
    sh(lab, &work, &["remote", "add", "origin", &text(&lab.join("there.git")).replace('\\', "/")]);
    sh(lab, &work, &["push", "-q", "-u", "origin", "main"]);
    for n in 0..worktrees {
        sh(lab, &work, &["worktree", "add", "-q", "-b", &format!("b{n}"), &text(&worktree(lab, n))]);
    }
    for dir in [work, worktree(lab, 0)] {
        for i in 0..40 {
            std::fs::write(dir.join(format!("d{}", i % 20)).join(format!("f{i}.txt")), "changed\n").unwrap();
        }
    }
}

/// The requests of one panel, on one engine.
#[derive(Clone)]
struct Panel {
    git: Arc<Git>,
    project: String,
    worktree: Option<String>,
}

impl Panel {
    async fn ask(&self, channel: &str, mut req: Value, worktree: Option<&str>) {
        if let Some(path) = worktree {
            req["worktree"] = json!(path);
        }
        if let Err(e) = handle_git(&self.git, Some(&self.project), channel, &req, cfg!(windows), &[]).await {
            panic!("git:{channel}: {e}");
        }
    }

    async fn here(&self, channel: &str, req: Value) {
        self.ask(channel, req, self.worktree.as_deref()).await;
    }

    async fn list(&self) {
        self.git.worktrees(&self.project, Some(&self.project), &[], self.worktree.as_deref()).await.unwrap();
    }

    async fn change(&self, channel: &str) {
        let id = IDS.fetch_add(1, Ordering::SeqCst);
        self.here(channel, json!({ "requestId": format!("req-waits-{id:06}"), "paths": ["d1/f1.txt"] })).await;
    }
}

type Aside = Vec<tokio::task::JoinHandle<()>>;

fn log() -> Value {
    json!({ "skip": 0, "count": 50 })
}

/// The first opening, up to the list of changes.
async fn open(p: &Panel, is_old: bool, aside: &mut Aside) {
    let list = |aside: &mut Aside| {
        let p = p.clone();
        aside.push(tokio::spawn(async move { p.list().await }));
    };
    if p.worktree.is_some() {
        if is_old {
            // The panel read the project folder until it knew where the work is done.
            let q = p.clone();
            aside.push(tokio::spawn(async move {
                q.ask("trust", json!({}), None).await;
                q.ask("status", json!({}), None).await;
            }));
        }
        p.list().await;
    } else if is_old {
        list(aside);
    }
    p.here("trust", json!({})).await;
    if is_old {
        list(aside);
    }
    p.here("status", json!({})).await;
}

/// A click on the plus or the minus of a file, up to the row in its new place.
async fn click(p: &Panel, channel: &str, is_old: bool, aside: &mut Aside) {
    p.change(channel).await;
    if is_old {
        let (a, b, c) = (p.clone(), p.clone(), p.clone());
        aside.push(tokio::spawn(async move { a.here("trust", json!({})).await }));
        aside.push(tokio::spawn(async move { b.list().await }));
        aside.push(tokio::spawn(async move { c.here("log", log()).await }));
    }
    p.here("status", json!({})).await;
}

/// The ended processes in the trace folder: when each began and ended.
fn processes(trace: &Path) -> Vec<(String, String)> {
    let mut runs = Vec::new();
    for entry in std::fs::read_dir(trace).unwrap().flatten() {
        let Ok(events) = std::fs::read_to_string(entry.path()) else { continue };
        let lines: Vec<Value> = events.lines().filter_map(|line| serde_json::from_str(line).ok()).collect();
        if let (Some(first), Some(last)) = (lines.first(), lines.last().filter(|last| last["event"] == "atexit")) {
            runs.push((first["time"].to_string(), last["time"].to_string()));
        }
    }
    runs
}

/// The longest row of processes that ran one after another.
fn row(mut runs: Vec<(String, String)>) -> usize {
    runs.sort_by(|a, b| a.1.cmp(&b.1));
    let (mut row, mut end) = (0, String::new());
    for (from, to) in runs {
        if from > end {
            row += 1;
            end = to;
        }
    }
    row
}

#[tokio::main]
async fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let lab = std::path::absolute(&args[1]).unwrap();
    if args[0] == "prepare" {
        return prepare(&lab, args[2].parse().unwrap());
    }
    let (is_counted, is_old) = (args[0] == "count", args[2] == "old");
    let trace = lab.join("trace");
    std::fs::create_dir_all(&trace).unwrap();
    for (place, tree) in [("project", None), ("worktree", Some(text(&worktree(&lab, 0))))] {
        let mut env = env(&lab);
        if is_counted {
            env.insert("GIT_TRACE2_EVENT".into(), trace.clone().into());
        }
        let bin = args.get(3).map_or(PathBuf::from("git"), PathBuf::from);
        let git = Arc::new(Git::new(GitOptions { bin, env: Some(env), ..Default::default() }));
        let p = Panel { git, project: text(&lab.join("work")), worktree: tree.clone() };
        for act in ["open", "stage", "unstage"] {
            if args.get(4).is_some_and(|only| only != act) {
                continue;
            }
            if act != "open" {
                // A click some time after the last one: what is remembered for seconds only is forgotten.
                tokio::time::sleep(Duration::from_millis(5200)).await;
            }
            let mut aside = Aside::new();
            let started = Instant::now();
            match act {
                "open" => open(&p, is_old, &mut aside).await,
                _ => click(&p, act, is_old, &mut aside).await,
            }
            let ms = started.elapsed().as_secs_f64() * 1000.0;
            let until_shown = if is_counted { processes(&trace) } else { Vec::new() };
            for task in aside {
                task.await.unwrap();
            }
            let mut line = json!({ "place": place, "act": act });
            if is_counted {
                line["processes"] = json!(processes(&trace).len());
                line["row"] = json!(row(until_shown));
                std::fs::remove_dir_all(&trace).unwrap();
                std::fs::create_dir_all(&trace).unwrap();
            } else {
                line["ms"] = json!(ms);
            }
            println!("{line}");
        }
    }
}
