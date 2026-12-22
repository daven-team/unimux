//! Where Codex reads skills. The folders moved between versions, so they follow the installed one.
use std::path::{Path, PathBuf};

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct CodexSkillLayout {
    /// The first version that reads these folders.
    pub min_version: &'static str,
    /// Starts with `<CODEX_HOME>` or `~`.
    pub user_dir: &'static str,
    /// Relative to the project folder.
    pub project_rel: &'static str,
    pub source_url: &'static str,
    pub verified_at: &'static str,
}

/// Ascending `min_version`. The two older layouts are not documented any more and come from the loader of that release.
/// Newer versions still read the older folders too; the documented ones are the target.
pub const CODEX_SKILL_LAYOUTS: &[CodexSkillLayout] = &[
    CodexSkillLayout {
        min_version: "0.66.0",
        user_dir: "<CODEX_HOME>/skills",
        project_rel: ".codex/skills",
        source_url: "https://github.com/openai/codex/blob/rust-v0.66.0/codex-rs/core/src/skills/loader.rs",
        verified_at: "2026-12-22",
    },
    CodexSkillLayout {
        min_version: "0.94.0",
        user_dir: "<CODEX_HOME>/skills",
        project_rel: ".agents/skills",
        source_url: "https://github.com/openai/codex/blob/rust-v0.94.0/codex-rs/core/src/skills/loader.rs",
        verified_at: "2026-12-22",
    },
    CodexSkillLayout {
        min_version: "0.95.0",
        user_dir: "~/.agents/skills",
        project_rel: ".agents/skills",
        source_url: "https://learn.chatgpt.com/docs/build-skills",
        verified_at: "2026-12-22",
    },
];

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct CodexSkillsCtx {
    pub codex_home: PathBuf,
    pub home: PathBuf,
    /// The installed version as the CLI detection reports it; `None` when it is not known.
    pub version: Option<String>,
}

/// The user's skills folder and the one inside a project. A version older than every layout gets the first one, an unknown
/// version the newest.
pub fn codex_skill_dirs(ctx: &CodexSkillsCtx) -> (PathBuf, &'static str) {
    let layout = match ctx.version.as_deref().and_then(version_parts) {
        None => CODEX_SKILL_LAYOUTS.last(),
        Some(version) => CODEX_SKILL_LAYOUTS
            .iter()
            .rfind(|layout| version_parts(layout.min_version).is_some_and(|min| min <= version))
            .or(CODEX_SKILL_LAYOUTS.first()),
    }
    .expect("the table is not empty");
    let (base, rest) = layout.user_dir.split_once('/').expect("a placeholder and a folder");
    let base: &Path = if base == "~" { &ctx.home } else { &ctx.codex_home };
    (rest.split('/').fold(base.to_owned(), |dir, part| dir.join(part)), layout.project_rel)
}

/// `0.174.0` and `0.95.0-alpha.3`; the part after a `-` does not count.
fn version_parts(version: &str) -> Option<[u64; 3]> {
    let mut parts = version.trim().split(['-', '+']).next()?.split('.').map(|part| part.parse().ok());
    let parsed = [parts.next()??, parts.next()??, parts.next()??];
    parts.next().is_none().then_some(parsed)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn ctx(version: Option<&str>) -> CodexSkillsCtx {
        CodexSkillsCtx { codex_home: "ch".into(), home: "h".into(), version: version.map(str::to_owned) }
    }

    #[test]
    fn codex_layout_by_version() {
        let first = CODEX_SKILL_LAYOUTS[0];
        let last = CODEX_SKILL_LAYOUTS.last().unwrap();
        assert_eq!(codex_skill_dirs(&ctx(Some("0.0.1"))).1, first.project_rel);
        assert_eq!(codex_skill_dirs(&ctx(None)).1, last.project_rel);
        for (version, dir, project) in [
            ("0.66.0", "ch/skills", ".codex/skills"),
            ("0.93.9", "ch/skills", ".codex/skills"),
            ("0.94.0", "ch/skills", ".agents/skills"),
            ("0.95.0-alpha.3", "h/.agents/skills", ".agents/skills"),
            ("0.174.0", "h/.agents/skills", ".agents/skills"),
            ("1.0.0", "h/.agents/skills", ".agents/skills"),
            ("nightly", "h/.agents/skills", ".agents/skills"),
        ] {
            assert_eq!(codex_skill_dirs(&ctx(Some(version))), (PathBuf::from(dir), project), "{version}");
        }
    }

    #[test]
    fn codex_skill_layouts_ascend_and_name_their_source() {
        let versions: Vec<_> = CODEX_SKILL_LAYOUTS.iter().map(|l| version_parts(l.min_version).unwrap()).collect();
        assert!(versions.is_sorted_by(|a, b| a < b));
        assert!(CODEX_SKILL_LAYOUTS.iter().all(|l| l.source_url.starts_with("https://") && !l.verified_at.is_empty()));
    }
}
