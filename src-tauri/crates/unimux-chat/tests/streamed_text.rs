//! Text of every adapter shows while it is written: its item starts first, else a window drops the parts. Checked over the
//! goldens of the recordings, so that a new adapter cannot forget it.
use std::collections::HashSet;
use std::path::Path;

use serde_json::Value;

#[test]
fn every_streamed_text_belongs_to_an_item_that_started() {
    for folder in ["acp", "claude-stream-json", "codex-app-server", "pi-rpc"] {
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/fixtures").join(folder);
        let versions = std::fs::read_dir(&root).unwrap().map(|e| e.unwrap().path()).filter(|p| p.is_dir());
        let files = versions.flat_map(|dir| std::fs::read_dir(dir).unwrap().map(|e| e.unwrap().path()));
        let mut deltas = 0;
        for file in files.filter(|p| p.to_string_lossy().ends_with(".events.json")) {
            let events: Vec<Value> = serde_json::from_str(&std::fs::read_to_string(&file).unwrap()).unwrap();
            let mut started = HashSet::new();
            for event in &events {
                match event["type"].as_str().unwrap() {
                    "itemStarted" => {
                        started.insert(event["item"]["id"].clone());
                    }
                    "textDelta" | "reasoningDelta" => {
                        deltas += 1;
                        assert!(started.contains(&event["itemId"]), "{}: {event}", file.display());
                    }
                    _ => {}
                }
            }
        }
        assert!(deltas > 0, "{folder} has no streamed text");
    }
}
