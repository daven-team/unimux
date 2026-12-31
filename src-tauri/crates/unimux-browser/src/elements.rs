//! The numbers of the elements. One is given once per tab and never again, and means one node of one document: a node that is
//! gone, or another document, is [`crate::BrowserError::ElementGone`]. Nothing is looked up again by its name.
//!
//! `page.js` gives the numbers in each document; here is which of them the agent was shown, and under which name.

use std::collections::HashMap;

/// An element as the agent was shown it.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Element {
    /// The frame it is in, and the document that was there.
    pub frame: String,
    pub document: String,
    pub name: String,
}

#[derive(Debug)]
pub struct Elements {
    /// The first number that was never given.
    pub next: u32,
    shown: HashMap<u32, Element>,
}

impl Default for Elements {
    fn default() -> Self {
        Self { next: 1, shown: HashMap::new() }
    }
}

impl Elements {
    pub fn show(&mut self, number: u32, element: Element) {
        self.shown.insert(number, element);
    }

    pub fn get(&self, number: u32) -> Option<&Element> {
        self.shown.get(&number)
    }

    /// Nothing that the agent was shown is there for it any more: another document, or the user had the page.
    pub fn void(&mut self) {
        self.shown.clear();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_number_is_good_only_while_the_agent_was_shown_it() {
        let mut elements = Elements::default();
        let element = Element { frame: "1".into(), document: "L".into(), name: "Search".into() };
        elements.show(4, element.clone());
        assert_eq!((elements.get(4), elements.get(5)), (Some(&element), None));
        elements.next = 9;
        elements.void();
        // The numbers go on.
        assert_eq!((elements.get(4), elements.next), (None, 9));
    }
}
