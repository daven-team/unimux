//! What the icon next to the clock shows (Windows): its entries, its words and its picture. Pure; [`super::system`] shows it.

use unimux_core::i18n::translate;

/// The accent of the renderer (`--accent`), for the mark on the icon.
const ACCENT: [u8; 3] = [0x6d, 0x8d, 0xfa];

#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Model {
    /// Who needs the user, as every other number of the app counts it.
    pub waiting: u32,
    pub working: u32,
    /// Whether it is on; `None` in a version without it.
    pub dock: Option<bool>,
    pub island: Option<bool>,
    /// The version that is downloaded.
    pub update: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Entry {
    /// Opens the one that waits longest.
    Waiting(u32),
    Open,
    Dock(bool),
    Island(bool),
    Line,
    Install(String),
    Quit,
}

impl Entry {
    pub fn id(&self) -> &'static str {
        match self {
            Entry::Waiting(_) => "tray-waiting",
            Entry::Open => "tray-open",
            Entry::Dock(_) => "tray-dock",
            Entry::Island(_) => "tray-island",
            Entry::Line => "",
            Entry::Install(_) => "tray-install",
            Entry::Quit => "tray-quit",
        }
    }

    pub fn text(&self, language: &str) -> String {
        match self {
            Entry::Waiting(n) => translate(language, "Potrzebują Cię: {n}", &[("n", &n.to_string())]),
            Entry::Open => translate(language, "Otwórz unimux", &[]),
            Entry::Dock(_) => translate(language, "Dok agentów", &[]),
            Entry::Island(_) => translate(language, "Wyspa", &[]),
            Entry::Line => String::new(),
            Entry::Install(version) => translate(language, "Zainstaluj wersję {version}", &[("version", version)]),
            Entry::Quit => translate(language, "Zakończ unimux", &[]),
        }
    }
}

/// At most six, and a line above the last ones.
pub fn entries(model: &Model) -> Vec<Entry> {
    let waiting = (model.waiting > 0).then_some(Entry::Waiting(model.waiting));
    waiting
        .into_iter()
        .chain([Entry::Open])
        .chain(model.dock.map(Entry::Dock))
        .chain(model.island.map(Entry::Island))
        .chain([Entry::Line])
        .chain(model.update.clone().map(Entry::Install))
        .chain([Entry::Quit])
        .collect()
}

pub fn tooltip(model: &Model, language: &str) -> String {
    let count = |n: u32, key: &str| (n > 0).then(|| translate(language, key, &[("n", &n.to_string())]));
    let lines = [count(model.waiting, "Potrzebują Cię: {n}"), count(model.working, "Pracuje: {n}")];
    std::iter::once("unimux".to_string()).chain(lines.into_iter().flatten()).collect::<Vec<_>>().join("\n")
}

/// A square picture as RGBA.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Picture {
    pub size: u32,
    pub rgba: Vec<u8>,
}

impl Picture {
    /// In another size: each pixel is the mean of those it covers.
    pub fn scaled(&self, size: u32) -> Picture {
        let step = f64::from(self.size) / f64::from(size);
        let span = |i: u32| {
            let from = (f64::from(i) * step) as u32;
            from..((f64::from(i + 1) * step).ceil() as u32).clamp(from + 1, self.size)
        };
        let mut rgba = Vec::with_capacity((size * size * 4) as usize);
        for y in 0..size {
            for x in 0..size {
                let covered = span(y).flat_map(|y| span(x).map(move |x| (y * self.size + x) as usize * 4));
                let (mut sum, mut alpha, mut count) = ([0u32; 3], 0u32, 0u32);
                for at in covered {
                    let a = u32::from(self.rgba[at + 3]);
                    for (channel, sum) in sum.iter_mut().enumerate() {
                        *sum += u32::from(self.rgba[at + channel]) * a;
                    }
                    alpha += a;
                    count += 1;
                }
                rgba.extend(sum.map(|sum| (sum / alpha.max(1)) as u8));
                rgba.push((alpha / count.max(1)) as u8);
            }
        }
        Picture { size, rgba }
    }

    /// With the blue "!" of the app in its corner: somebody needs the user, and a hidden window has no button on the taskbar
    /// that could flash.
    pub fn marked(&self) -> Picture {
        /// Samples of a pixel in each direction, for smooth edges.
        const FINE: u32 = 4;
        let size = f64::from(self.size);
        let radius = size * 0.31;
        let middle = (size - radius, size - radius);
        let mut out = self.clone();
        for y in 0..self.size {
            for x in 0..self.size {
                let (mut disc, mut sign, mut gap) = (0u32, 0u32, 0u32);
                for sample in 0..FINE * FINE {
                    let fine = |i: u32, at: u32| f64::from(at) + (f64::from(i) + 0.5) / f64::from(FINE);
                    let (dx, dy) = (fine(sample % FINE, x) - middle.0, fine(sample / FINE, y) - middle.1);
                    let away = dx.hypot(dy);
                    let stroke = dx.abs() <= radius * 0.17
                        && ((-0.62..=0.12).contains(&(dy / radius)) || (0.32..=0.64).contains(&(dy / radius)));
                    sign += u32::from(stroke);
                    disc += u32::from(away <= radius && !stroke);
                    gap += u32::from(away > radius && away <= radius * 1.18);
                }
                let at = ((y * self.size + x) * 4) as usize;
                let all = FINE * FINE;
                if disc + sign > 0 {
                    let mix = |blue: u8| ((u32::from(blue) * disc + 255 * sign) / (disc + sign)) as u8;
                    let covers = (disc + sign) * 255 / all;
                    let under = u32::from(out.rgba[at + 3]) * (all - disc - sign - gap) / all;
                    for (channel, blue) in ACCENT.into_iter().enumerate() {
                        let old = u32::from(out.rgba[at + channel]);
                        out.rgba[at + channel] = ((u32::from(mix(blue)) * covers + old * under) / (covers + under).max(1)) as u8;
                    }
                    out.rgba[at + 3] = (covers + under).min(255) as u8;
                } else {
                    out.rgba[at + 3] = (u32::from(out.rgba[at + 3]) * (all - gap) / all) as u8;
                }
            }
        }
        out
    }
}

/// The parts of unimux on the desktop that this version has: `settings/services.ts` says so for the rows of the settings, and
/// what has a row has an entry.
pub fn has_part(name: &str) -> bool {
    const SERVICES: &str = include_str!("../../../../../src/renderer/src/settings/services.ts");
    SERVICES.lines().any(|line| line.trim() == format!("{name}: true,"))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn whoever_waits_comes_first_and_only_then() {
        let rest = Model { working: 2, ..Model::default() };
        assert_eq!(entries(&rest), [Entry::Open, Entry::Line, Entry::Quit]);
        let waits = Model { waiting: 2, ..rest };
        assert_eq!(entries(&waits), [Entry::Waiting(2), Entry::Open, Entry::Line, Entry::Quit]);
        assert_eq!(Entry::Waiting(2).text("pl"), "Potrzebują Cię: 2");
    }

    #[test]
    fn there_are_never_more_than_six() {
        let all = Model { waiting: 1, working: 1, dock: Some(true), island: Some(false), update: Some("1.3.1".into()) };
        let entries = entries(&all);
        assert_eq!(
            entries,
            [
                Entry::Waiting(1),
                Entry::Open,
                Entry::Dock(true),
                Entry::Island(false),
                Entry::Line,
                Entry::Install("1.3.1".into()),
                Entry::Quit
            ]
        );
        assert_eq!(entries.iter().filter(|entry| **entry != Entry::Line).count(), 6);
        let ids: std::collections::HashSet<_> = entries.iter().map(Entry::id).collect();
        assert_eq!(ids.len(), entries.len());
    }

    #[test]
    fn every_entry_has_words_in_every_language() {
        let all =
            [Entry::Waiting(3), Entry::Open, Entry::Dock(true), Entry::Island(true), Entry::Install("9.9".into()), Entry::Quit];
        for entry in all {
            let polish = entry.text("pl");
            for language in ["en", "de", "es", "fr", "pt"] {
                let text = entry.text(language);
                assert!(!text.is_empty() && !text.contains('{'), "{text}");
                // "Dock" and the like may be the same word somewhere, but never the Polish one.
                assert_ne!(text, polish, "{language}");
            }
        }
    }

    #[test]
    fn the_tooltip_counts_only_what_there_is() {
        let model = |waiting, working| Model { waiting, working, ..Model::default() };
        assert_eq!(tooltip(&model(0, 0), "pl"), "unimux");
        assert_eq!(tooltip(&model(1, 2), "pl"), "unimux\nPotrzebują Cię: 1\nPracuje: 2");
        assert_eq!(tooltip(&model(0, 2), "pl"), "unimux\nPracuje: 2");
    }

    #[test]
    fn the_mark_is_blue_with_a_white_sign_and_leaves_the_rest_of_the_icon() {
        let icon = Picture { size: 32, rgba: [10, 20, 30, 255].repeat(32 * 32) };
        for size in [16, 20, 24, 32] {
            let marked = icon.scaled(size).marked();
            let at = |x: f64, y: f64| {
                let (x, y) = ((x * f64::from(size)) as usize, (y * f64::from(size)) as usize);
                <[u8; 4]>::try_from(&marked.rgba[(y * size as usize + x) * 4..][..4]).unwrap()
            };
            assert_eq!(at(0.1, 0.1), [10, 20, 30, 255], "{size}");
            assert_eq!(at(0.5, 0.69), [ACCENT[0], ACCENT[1], ACCENT[2], 255], "{size}");
            let [r, g, b, a] = at(0.69, 0.6);
            assert!(r > 180 && g > 190 && b > 240 && a == 255, "{size}: {r} {g} {b} {a}");
        }
        assert_ne!(icon.marked(), icon);
    }

    #[test]
    fn the_colour_of_the_mark_is_the_accent() {
        let css = include_str!("../../../../../src/renderer/src/theme/tokens.css");
        let accent = css.split(';').find_map(|line| line.trim().strip_prefix("--accent:")).unwrap().trim();
        let [r, g, b] = ACCENT;
        assert_eq!(accent, format!("#{r:02x}{g:02x}{b:02x}"));
    }

    #[test]
    fn a_part_is_there_once_its_row_is() {
        assert!(has_part("background") && has_part("startWithSystem"));
        assert!(!has_part("nothing"));
    }
}
