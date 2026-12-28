//! Times the project search over a generated project (4,000 files in 320 folders, about 50 MB). The folder is made on the
//! first run and reused, so two builds can be run in turns over the same files; every row ends with a hash of the whole
//! answer, which must be the same for both.
//!
//! `cargo run --release -p unimux-files --example search_speed -- <empty folder> [rounds]`

use std::fs;
use std::hash::{DefaultHasher, Hash, Hasher};
use std::path::Path;
use std::time::Instant;

use serde_json::{Value, json};
use unimux_files::search::{clock, search_project};

const FILES: usize = 4000;
const FOLDERS: usize = 320;
const WORDS: &[&str] = &[
    "const", "let", "return", "function", "export", "import", "from", "value", "result", "index", "item", "options", "path",
    "name", "string", "number", "await", "async", "Promise", "useState", "render", "session", "terminal", "window", "żółty",
    "plik", "zmiana", "=>", "===", "&&", "{", "}", "(", ")", ";", "0", "1", "42", "null", "true", "false", "// note",
];

struct Random(u64);

impl Random {
    fn next(&mut self, below: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % below as u64) as usize
    }
}

/// Folders of uneven size (many with a few files), files of 1 to about 40 KB, a binary one here and there.
fn make(root: &Path) {
    let mut r = Random(0x9e37_79b9_7f4a_7c15);
    for i in 0..FILES {
        let folder = r.next(FOLDERS).min(r.next(FOLDERS));
        let dir = root.join(format!("part{}/area{}/unit{folder}", folder % 7, folder % 31));
        fs::create_dir_all(&dir).unwrap();
        if i % 97 == 0 {
            fs::write(dir.join(format!("image{i}.bin")), [0u8, 1, 2, 3]).unwrap();
            continue;
        }
        let size = 1000 + r.next(12_000) + r.next(12_000) + if r.next(20) == 0 { 25_000 } else { 0 };
        let mut text = String::with_capacity(size + 200);
        while text.len() < size {
            text.push_str(&"  ".repeat(r.next(5)));
            for _ in 0..1 + r.next(12) {
                text.push_str(WORDS[r.next(WORDS.len())]);
                text.push(' ');
            }
            if r.next(60_000) == 0 {
                text.push_str("RareMarkerWord");
            }
            text.push('\n');
        }
        fs::write(dir.join(format!("file{i}.ts")), text).unwrap();
    }
}

fn hash(v: &Value) -> u64 {
    let mut h = DefaultHasher::new();
    v.to_string().hash(&mut h);
    h.finish()
}

fn main() {
    let mut args = std::env::args().skip(1);
    let root = args.next().expect("the folder of the test project");
    let rounds: usize = args.next().map_or(5, |n| n.parse().expect("a number of rounds"));
    if !Path::new(&root).join("part0").exists() {
        make(Path::new(&root));
    }
    let cases = [
        ("rare word", json!({ "query": "raremarkerword" })),
        ("rare word, exact case", json!({ "query": "RareMarkerWord", "caseSensitive": true })),
        ("no hit, Polish", json!({ "query": "zażółcić" })),
        ("whole word", json!({ "query": "marker", "wholeWord": true })),
        ("common word (5000 limit)", json!({ "query": "session" })),
        ("regex, rare", json!({ "query": "rare\\w+word", "regex": true })),
    ];
    for (name, options) in cases {
        let mut times = Vec::new();
        let mut last = Value::Null;
        for _ in 0..rounds {
            let t = Instant::now();
            last = search_project(&root, &options, &clock(), None).unwrap();
            times.push(t.elapsed().as_secs_f64() * 1000.0);
        }
        times.sort_by(f64::total_cmp);
        println!(
            "{name}\tmedian {:.1} ms\tmin {:.1} ms\tmatches {} scanned {} skipped {}\t{:016x}",
            times[times.len() / 2],
            times[0],
            last["matches"],
            last["scanned"],
            last["skipped"],
            hash(&last)
        );
    }
}
