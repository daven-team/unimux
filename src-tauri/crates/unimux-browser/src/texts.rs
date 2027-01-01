//! What an agent typed in the pages of a chat, and where it can still be. A page can keep a text (`sessionStorage`, another tab) and
//! send it after a reload, so it is the site that has it and not the document: it counts as long as any tab of the chat is on a site
//! that got it, and again when one goes back there.

use std::collections::BTreeSet;

use crate::site::Site;

/// The registered name: what is kept for `http` and for another port is not far from it.
pub fn host_of(site: &Site) -> String {
    site.host().to_string()
}

/// Something the agent put into a field.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Typed {
    pub field: String,
    pub text: String,
    /// False: chosen from a list. It is shown with the rest and is no reason to hold what the page sends.
    pub is_text: bool,
}

struct Text {
    /// The site of the field, that of the page around it, and where the page that opened it was.
    hosts: Vec<String>,
    tab: u32,
    typed: Typed,
    /// A tab is on one of these sites.
    is_live: bool,
}

#[derive(Default)]
pub struct Texts {
    all: Vec<Text>,
    /// How often something began to count: a yes is for what its card showed.
    mark: u64,
}

impl Texts {
    /// Before it is typed.
    pub fn add(&mut self, hosts: impl IntoIterator<Item = String>, tab: u32, typed: Typed) {
        self.mark += 1;
        self.all.push(Text { hosts: hosts.into_iter().collect(), tab, typed, is_live: true });
    }

    /// The last one did not get into the page at all.
    pub fn take_back(&mut self) {
        if self.all.pop().is_some() {
            // The cards that were shown are whole again.
            self.mark -= 1;
        }
    }

    /// The sites have nothing any more.
    pub fn clear(&mut self) {
        self.all.clear();
        self.mark += 1;
    }

    /// `open`: where the tabs are. True: something counts that did not a moment ago.
    pub fn settle(&mut self, open: &BTreeSet<String>) -> bool {
        let mut has_more = false;
        for text in &mut self.all {
            let is_live = text.hosts.iter().any(|host| open.contains(host));
            has_more |= is_live && !text.is_live;
            text.is_live = is_live;
        }
        self.mark += u64::from(has_more);
        has_more
    }

    pub fn mark(&self) -> u64 {
        self.mark
    }

    fn live(&self) -> impl Iterator<Item = &Text> {
        self.all.iter().filter(|text| text.is_live)
    }

    /// Whether what the pages send may have a text of the agent in it.
    pub fn holds(&self) -> bool {
        self.live().any(|text| text.typed.is_text)
    }

    /// Whether a tab that is at `open` may have one.
    pub fn is_at(&self, open: &BTreeSet<String>) -> bool {
        self.live().any(|text| text.typed.is_text && text.hosts.iter().any(|host| open.contains(host)))
    }

    pub fn is_in_tab(&self, tab: u32) -> bool {
        self.live().any(|text| text.typed.is_text && text.tab == tab)
    }

    /// All that counts, each once, what was typed in the tab `first` before the rest.
    pub fn shown(&self, first: u32) -> Vec<Typed> {
        let mut shown: Vec<Typed> = Vec::new();
        for is_first in [true, false] {
            for text in self.live().filter(|text| (text.tab == first) == is_first) {
                if !shown.contains(&text.typed) {
                    shown.push(text.typed.clone());
                }
            }
        }
        shown
    }
}

#[cfg(test)]
mod tests {
    use url::Url;

    use super::*;

    fn site(url: &str) -> Site {
        Site::of(&Url::parse(url).unwrap()).unwrap()
    }

    fn at(hosts: &[&str]) -> BTreeSet<String> {
        hosts.iter().map(ToString::to_string).collect()
    }

    fn typed(text: &str, is_text: bool) -> Typed {
        Typed { field: "Name".into(), text: text.into(), is_text }
    }

    #[test]
    fn a_text_counts_while_a_tab_is_where_it_was_typed_and_again_when_one_goes_back() {
        let mut texts = Texts::default();
        texts.add(["https://pay.test", "https://www.shop.test:8443"].map(|url| host_of(&site(url))), 1, typed("a", true));
        let first = texts.mark();
        // The frame, the page around it, and another scheme or port of them.
        for (open, holds) in [(&["shop.test", "x.test"][..], true), (&["pay.test"], true), (&["x.test"], false), (&[], false)] {
            texts.settle(&at(open));
            assert_eq!(
                (texts.holds(), texts.is_at(&at(open)), texts.shown(1).len()),
                (holds, holds, usize::from(holds)),
                "{open:?}"
            );
        }
        assert_eq!(texts.mark(), first);
        assert!(texts.settle(&at(&["shop.test"])) && texts.holds() && texts.mark() > first);
        assert!(!texts.settle(&at(&["shop.test"])));
        assert!(!texts.is_at(&at(&["x.test"])));
        texts.clear();
        assert!(!texts.settle(&at(&["shop.test"])) && !texts.holds());
    }

    #[test]
    fn what_is_shown_is_all_of_it_once_and_the_own_tab_first() {
        let mut texts = Texts::default();
        for (tab, text, is_text) in [(1, "a", true), (2, "b", false), (1, "a", true), (2, "c", true)] {
            texts.add(["shop.test".to_string()], tab, typed(text, is_text));
        }
        let of = |tab| texts.shown(tab).into_iter().map(|typed| typed.text).collect::<Vec<_>>();
        assert_eq!((of(1), of(2)), (vec!["a".into(), "b".into(), "c".into()], vec!["b".to_string(), "c".into(), "a".into()]));
        texts.take_back();
        // A choice is no reason to hold anything.
        assert_eq!((texts.is_in_tab(1), texts.is_in_tab(2)), (true, false));
    }
}
