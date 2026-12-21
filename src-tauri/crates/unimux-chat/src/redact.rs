//! Redaction of diagnostics text: every secret value and every `Bearer <x>` / `token=<x>` value becomes `***`.

/// What a redacted value becomes.
pub const MASK: &str = "***";

/// `text` with every non-empty value of `secrets` (longest first) and every value after `Bearer ` or `token=` (ASCII case
/// ignored, so `access_token=` too) replaced by `***`. A value ends at whitespace, a quote, `,`, `&` or `;`.
pub fn redact(text: &str, secrets: &[String]) -> String {
    let mut values: Vec<&str> = secrets.iter().map(String::as_str).filter(|s| !s.is_empty()).collect();
    values.sort_by_key(|s| std::cmp::Reverse(s.len()));
    values.dedup();
    let mut out = text.to_string();
    for value in values {
        if out.contains(value) {
            out = out.replace(value, MASK);
        }
    }
    let out = mask_after(&out, "bearer ");
    mask_after(&out, "token=")
}

fn ends_value(c: char) -> bool {
    c.is_whitespace() || matches!(c, '"' | '\'' | ',' | '&' | ';')
}

/// Masks the value after every (ASCII case-insensitive) `marker`.
fn mask_after(text: &str, marker: &str) -> String {
    // ASCII lowercasing keeps every byte offset, so positions in `lower` are positions in `text`.
    let lower = text.to_ascii_lowercase();
    let mut out = String::with_capacity(text.len());
    let mut pos = 0;
    while let Some(found) = lower[pos..].find(marker) {
        let start = pos + found + marker.len();
        out.push_str(&text[pos..start]);
        let end = text[start..].find(ends_value).map_or(text.len(), |e| start + e);
        if end > start {
            out.push_str(MASK);
        }
        pos = end;
    }
    out.push_str(&text[pos..]);
    out
}

#[cfg(test)]
mod tests {
    use crate::redact;

    #[test]
    fn diagnostics_never_contain_secret_values() {
        let text = redact::redact("argv --x Bearer abc123 env KEY=s3cret-value token=zzz", &["s3cret-value".into()]);
        assert_eq!(text, "argv --x Bearer *** env KEY=*** token=***");
    }

    #[test]
    fn markers_ignore_case_and_values_end_at_separators() {
        let text = redact::redact(
            "Authorization: bearer x.y.z\n?access_token=abc&x=1 \"TOKEN=q\" token= żółw",
            &[String::new(), "żółw".into()],
        );
        assert_eq!(text, "Authorization: bearer ***\n?access_token=***&x=1 \"TOKEN=***\" token= ***");
    }

    #[test]
    fn longer_secrets_go_first() {
        assert_eq!(redact::redact("key=abcdef", &["abc".into(), "abcdef".into()]), "key=***");
    }
}
