//! Parity with the TS model (`src/shared/dashboard.ts`): the rows come from `scripts/goldens-dashboard.mjs`.

use serde_json::Value;
use unimux_dashboard::apply::{Actor, Change, apply_change};
use unimux_dashboard::{
    chart::validate_chart,
    model::{Dashboard, decode_dashboard},
};

/// Every JSON number as f64, so 7 and 7.0 compare equal (key order is ignored by Value equality).
fn numbers_as_f64(v: Value) -> Value {
    match v {
        Value::Number(n) => serde_json::json!(n.as_f64().unwrap()),
        Value::Array(a) => Value::Array(a.into_iter().map(numbers_as_f64).collect()),
        Value::Object(m) => Value::Object(m.into_iter().map(|(k, v)| (k, numbers_as_f64(v))).collect()),
        other => other,
    }
}

fn rows(name: &str) -> Vec<Value> {
    let path = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../../test/golden").join(name);
    std::fs::read_to_string(&path).unwrap().lines().filter(|l| !l.is_empty()).map(|l| serde_json::from_str(l).unwrap()).collect()
}

#[test]
fn apply_change_matches_the_ts_model() {
    for (i, row) in rows("dashboard-apply.jsonl").iter().enumerate() {
        let snapshot: Dashboard = serde_json::from_value(row["snapshot"].clone()).unwrap();
        let change: Change = serde_json::from_value(row["change"].clone()).unwrap();
        let actor: Actor = serde_json::from_value(row["actor"].clone()).unwrap();
        let out = match apply_change(&snapshot, &change, &actor, row["now"].as_i64().unwrap()) {
            Ok(d) => serde_json::json!({ "ok": true, "dashboard": d }),
            Err(r) => serde_json::json!({ "ok": false, "refusal": { "code": r.code() } }),
        };
        let mut want = row["out"].clone();
        if let Some(r) = want.get_mut("refusal") {
            r.as_object_mut().unwrap().remove("detail");
        }
        assert_eq!(numbers_as_f64(out), numbers_as_f64(want), "row {i}");
    }
}

#[test]
fn decode_matches_the_ts_decoder() {
    for (i, row) in rows("dashboard-decode.jsonl").iter().enumerate() {
        assert_eq!(
            numbers_as_f64(serde_json::to_value(decode_dashboard(&row["raw"])).unwrap()),
            numbers_as_f64(row["out"].clone()),
            "row {i}"
        );
    }
}

#[test]
fn chart_check_matches_parse_chart() {
    for row in rows("dashboard-chart.jsonl") {
        assert_eq!(validate_chart(row["source"].as_str().unwrap()).is_ok(), row["ok"].as_bool().unwrap(), "{}", row["source"]);
    }
}
