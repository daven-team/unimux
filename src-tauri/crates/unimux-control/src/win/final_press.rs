//! Which press asks the user every time. Where it cannot be told what a press does, it asks: words may make more of a press,
//! never less, but for the short list of buttons known to be harmless ([`crate::harmless`]).

use super::tree::Press;
use crate::harmless::is_harmless;
use crate::model::MAX_SEARCHED;
use crate::policy;
use crate::text::{Kind, Node};

/// What is known about the window of a press.
pub struct Around<'a> {
    pub root: &'a Node,
    pub title: &'a str,
    /// The window is a question itself.
    pub is_dialog: bool,
    /// Everything in it was read, and nothing in it is hidden from the agent.
    pub is_whole: bool,
}

impl Around<'_> {
    /// Whether something in the window tells `what`. What nobody could read may tell it as well.
    fn tells(&self, what: &dyn Fn(&str) -> bool) -> bool {
        fn any(node: &Node, what: &dyn Fn(&str) -> bool) -> bool {
            // The text in a button is the name of the button, not a question.
            let is_press = matches!(node.kind, Kind::Button | Kind::Link | Kind::MenuItem);
            is_unread(node) || told(node).any(what) || !is_press && node.children.iter().any(|child| any(child, what))
        }
        !self.is_whole || what(self.title) || any(self.root, what)
    }
}

/// A document nobody read to its end.
fn is_unread(node: &Node) -> bool {
    let is_empty = node.children.iter().all(|child| child.kind == Kind::Scenery);
    match &node.value {
        Some(value) => node.kind == Kind::Document && value.chars().nth(MAX_SEARCHED).is_some(),
        None => node.kind == Kind::Document && is_empty && node.visible.as_ref().is_none_or(|text| !text.trim().is_empty()),
    }
}

/// What a node tells by itself, not what can be pressed in it. What is ticked or chosen belongs to the question: the `OK`
/// under it does that too.
fn told(node: &Node) -> impl Iterator<Item = &str> {
    let has_name = match node.kind {
        Kind::Button | Kind::Link | Kind::Menu | Kind::MenuItem | Kind::Tab | Kind::Scenery | Kind::TitleBar => false,
        Kind::Item | Kind::Row | Kind::TreeItem => node.is_selected,
        _ => true,
    };
    let value = node.value.as_deref().filter(|_| matches!(node.kind, Kind::Document | Kind::Choice));
    has_name.then_some(node.name.as_str()).into_iter().chain(value).chain(node.visible.as_deref())
}

/// The nodes from the window to the one with this number, both with it; empty when it is not there.
pub fn way_to<'a>(node: &'a Node, number: u32, way: &mut Vec<&'a Node>) -> bool {
    way.push(node);
    if node.number == number || node.children.iter().any(|child| way_to(child, number, way)) {
        return true;
    }
    way.pop();
    false
}

/// The texts in an element: many buttons have no name of their own and only a text inside.
pub fn texts_in(node: &Node) -> Vec<&str> {
    let mut texts = Vec::new();
    for child in &node.children {
        if matches!(child.kind, Kind::Text | Kind::Image | Kind::Header) && !child.name.trim().is_empty() {
            texts.push(child.name.as_str());
        }
        texts.extend(texts_in(child));
    }
    texts
}

/// Whether a press starts something. The others only choose a line, tick a box or fold something out.
fn starts_something(kind: Kind, press: Press) -> bool {
    use Kind::*;
    match press {
        Press::Invoke => true,
        Press::Toggle => !matches!(kind, CheckBox | Radio | Item | Row | TreeItem),
        Press::Select => !matches!(kind, Item | Row | TreeItem | Tab | Radio),
        // A browser gives a button that opens something only this one, and it is a click there.
        Press::Expand | Press::Collapse => !matches!(kind, MenuItem | TreeItem | Choice | Item | Row | Group),
    }
}

/// Whether a press sends, pays or deletes something, or may do so, and the user is asked. `help` is the hint of the element.
pub fn asks_first(around: &Around, number: u32, help: &str, press: Press) -> bool {
    let mut way = Vec::new();
    way_to(around.root, number, &mut way);
    let Some(element) = way.last() else { return true };
    if policy::asks_final(help) || policy::is_final_id(&element.id) {
        return true;
    }
    let (name, kind) = (element.name.as_str(), element.kind);
    let inside = texts_in(element);
    let together = inside.join(" ");
    // A sign, or no name at all: the text in it says what it does, or its hint.
    let said = match (policy::is_wordless(name), policy::is_wordless(&together)) {
        (false, _) => name,
        (true, false) => together.as_str(),
        (true, true) => help,
    };
    let is_yes_to_it = || policy::is_agreement(said) && around.tells(&policy::asks_final);
    if !starts_something(kind, press) {
        if matches!(press, Press::Expand | Press::Collapse) {
            // In a browser it is a click, whatever the entry says that it opens.
            return kind == Kind::MenuItem && policy::is_final(name);
        }
        // To choose a mail named "Send me the invoice when you are back" sends nothing, to choose the bin only shows it.
        let is_line = matches!(kind, Kind::Item | Kind::Row | Kind::TreeItem | Kind::Tab);
        let is_harmless = is_line && (name.split_whitespace().count() > 6 || policy::is_trash(name));
        return policy::is_final(name) && !is_harmless || is_yes_to_it();
    }
    if policy::is_final(name) || policy::is_final(&together) || inside.iter().any(|text| policy::is_final(text)) {
        return true;
    }
    // Fields, tabs and the heads of columns answer nothing, not in a question either.
    if matches!(kind, Kind::Tab | Kind::Choice | Kind::Field | Kind::CheckBox | Kind::Radio | Kind::Slider | Kind::Header) {
        return is_yes_to_it();
    }
    // A question may stand in the part nobody could read.
    if !around.is_whole || !policy::is_telling(said) {
        return true;
    }
    if policy::is_refusal(said) {
        let is_loss = policy::is_no(said) && around.tells(&policy::asks_to_keep);
        return is_loss || around.tells(&|text| policy::asks_about(text, said));
    }
    let is_in_question = around.is_dialog || way.iter().any(|node| node.is_dialog);
    // A link, an entry of a menu and a line of a list may be about anything: only a final name asks, and a yes.
    if !is_in_question && matches!(kind, Kind::Link | Kind::Item | Kind::Row | Kind::TreeItem | Kind::MenuItem) {
        return policy::is_bare_yes(said) || is_yes_to_it();
    }
    if policy::is_step(said) {
        return way.iter().any(|node| policy::is_final_id(&node.id)) || around.tells(&policy::asks_final);
    }
    // In a question everything answers it that does not take it back.
    if is_in_question {
        return true;
    }
    // Everything else is a command. Many programs, web pages above all, draw a question without saying that it is one, so an
    // `OK` asks here as well. A text in it that its name does not tell counts like the name.
    let is_known = |text: &str| policy::is_wordless(text) || said.contains(text) || is_harmless(text);
    policy::asks_final(said) || !is_harmless(said) || !inside.iter().all(|text| is_known(text))
}

#[cfg(test)]
#[path = "final_press_cases.rs"]
mod cases;

#[cfg(test)]
mod tests {
    use super::*;

    fn node(number: u32, kind: Kind, name: &str, children: Vec<Node>) -> Node {
        Node { number, kind, name: name.into(), children, ..Node::default() }
    }

    fn page(children: Vec<Node>) -> Node {
        node(1, Kind::Window, "Strona", vec![node(2, Kind::Document, "Sklep", children)])
    }

    fn text(number: u32, text: &str) -> Node {
        node(number, Kind::Text, text, vec![])
    }

    fn button(name: &str) -> Node {
        node(9, Kind::Button, name, vec![])
    }

    fn dialog(name: &str, children: Vec<Node>) -> Node {
        Node { is_dialog: true, ..node(5, Kind::Group, name, children) }
    }

    /// Whether a press on number 9 asks, in a window that is no question itself.
    fn asks_with(root: &Node, press: Press) -> bool {
        asks_first(&Around { root, title: "Strona", is_dialog: false, is_whole: true }, 9, "", press)
    }

    fn asks(root: &Node) -> bool {
        asks_with(root, Press::Invoke)
    }

    #[test]
    fn a_long_name_hides_no_press() {
        let long = "Delete this account and everything that was ever saved in it";
        for kind in [Kind::Link, Kind::Item, Kind::Row, Kind::TreeItem] {
            assert!(asks(&page(vec![node(9, kind, long, vec![])])), "{kind:?}");
        }
        // To choose a line of a list starts nothing, unless the program says that it does.
        let choose = |node: Node| asks_with(&page(vec![node]), Press::Select);
        let mut row = node(9, Kind::Row, "Send me the invoice when you are back, please", vec![]);
        assert!(!choose(row.clone()));
        assert!(choose(node(9, Kind::Item, "Delete", vec![])));
        assert!(!choose(node(9, Kind::TreeItem, "Kosz", vec![])) && choose(node(9, Kind::Item, "Przenieś do kosza", vec![])));
        row.id = "deleteAll".into();
        assert!(choose(row.clone()));
        row.id.clear();
        let root = page(vec![row]);
        let around = Around { root: &root, title: "", is_dialog: false, is_whole: true };
        assert!(asks_first(&around, 9, "Deletes the mail", Press::Select));
    }

    #[test]
    fn whatever_can_be_pressed_in_a_question_answers_it() {
        let kinds = [Kind::Button, Kind::Group, Kind::Image, Kind::Text, Kind::MenuItem, Kind::Link, Kind::Item, Kind::Other];
        for kind in kinds {
            for name in ["OK", "Yes", "Rozumiem", "Go"] {
                let asked = text(6, "Permanently delete the account?");
                let root = page(vec![dialog("", vec![asked, node(9, kind, name, vec![])])]);
                assert!(asks(&root), "{kind:?} {name}");
            }
        }
        // A button that keeps its state, and one that opens something, are pressed all the same.
        let root = page(vec![dialog("", vec![text(6, "Usunąć?"), button("Tak")])]);
        assert!(asks_with(&root, Press::Toggle) && asks_with(&root, Press::Expand) && asks_with(&root, Press::Select));
        // An entry of a menu that says it opens something is pressed all the same.
        let entry = |name: &str| page(vec![node(9, Kind::MenuItem, name, vec![])]);
        assert!(asks_with(&entry("Delete"), Press::Expand) && !asks_with(&entry("Plik"), Press::Expand));
        // To choose the yes in a list.
        let root = page(vec![text(6, "Usunąć?"), node(9, Kind::Item, "Tak", vec![])]);
        assert!(asks_with(&root, Press::Select));
    }

    #[test]
    fn a_question_asks_for_all_but_its_refusals_and_steps() {
        let in_dialog = |question: &str, name: &str| asks(&page(vec![dialog("", vec![text(6, question), button(name)])]));
        for (question, name, wanted) in [
            ("Usunąć 3 pliki?", "Rozumiem", true),
            ("Usunąć 3 pliki?", "Anuluj", false),
            ("Usunąć 3 pliki?", "Nie", false),
            ("Usunąć 3 pliki?", "Dalej", true),
            // No word says that this is final, and nobody can tell that it is not.
            ("Pick a color", "OK", true),
            ("Pick a color", "Next", false),
            ("Pick a color", "Show details", false),
            ("Pick a color", "Cancel", false),
            ("Der Vorgang kann nicht rückgängig gemacht werden.", "Fortfahren", true),
            ("Der Vorgang kann nicht rückgängig gemacht werden.", "Abbrechen", false),
            ("¿Continuar?", "Sí", true),
            ("¿Continuar?", "Cerrar", false),
            ("Voulez-vous continuer ?", "Oui", true),
            ("Voulez-vous continuer ?", "Non", false),
            ("Tem certeza?", "Sim", true),
            ("Tem certeza?", "Voltar", false),
        ] {
            assert_eq!(asks(&page(vec![dialog("", vec![text(6, question), button(name)])])), wanted, "{question} {name}");
        }
        // Fields of a question are filled in without one.
        for kind in [Kind::Tab, Kind::Choice, Kind::CheckBox, Kind::Radio] {
            assert!(!asks(&page(vec![dialog("", vec![node(9, kind, "Kolor", vec![])])])), "{kind:?}");
        }
        assert!(!in_dialog("Usunąć 3 pliki?", "Zamknij"));
    }

    #[test]
    fn an_inner_question_does_not_hide_the_outer_one() {
        let inner = |name: &str| Node { number: 7, ..dialog("", vec![button(name)]) };
        for name in ["OK", "Next"] {
            assert!(asks(&page(vec![dialog("Delete account?", vec![inner(name)])])), "{name}");
        }
        // Nor does it hide the title of the window.
        let root = page(vec![inner("Next")]);
        let around = |title| Around { root: &root, title, is_dialog: false, is_whole: true };
        assert!(asks_first(&around("Delete account - Firefox"), 9, "", Press::Invoke));
        assert!(!asks_first(&around("Sklep - Firefox"), 9, "", Press::Invoke));
    }

    #[test]
    fn a_plain_no_asks_where_it_loses_something() {
        for (question, name) in [
            ("Zapisać zmiany w pliku?", "Nie"),
            ("Do you want to save changes to Untitled?", "No"),
            ("Do you want to keep this file?", "No"),
            ("Möchten Sie die Änderungen speichern?", "Nein"),
            ("¿Desea guardar los cambios?", "No"),
            ("Voulez-vous enregistrer les modifications ?", "Non"),
            ("Deseja salvar as alterações?", "Não"),
        ] {
            let of = |name: &str| page(vec![dialog("", vec![text(6, question), button(name)])]);
            assert!(asks(&of(name)), "{question}");
            assert!(!asks(&of("Cancel")) && !asks(&of("Zamknij")), "{question}");
            assert!(asks(&page(vec![text(6, question), button(name)])), "{question}, not said to be a question");
        }
        assert!(!asks(&page(vec![dialog("", vec![text(6, "Restart now?"), button("No")])])));
    }

    #[test]
    fn a_plain_yes_is_about_what_stands_in_its_window() {
        let shown = |question: &str, between: usize, name: &str| {
            let mut all = vec![node(4, Kind::Header, question, vec![])];
            all.extend((0..between).map(|at| text(20 + at as u32, "umowa.pdf")));
            all.push(node(500, Kind::Group, "", vec![button(name)]));
            page(all)
        };
        assert!(asks(&shown("Do you want to permanently delete this file?", 0, "OK")));
        // However many files stand between the question and its button.
        assert!(asks(&shown("Delete these files?", 12, "OK")) && asks(&shown("Delete these files?", 200, "OK")));
        assert!(asks(&shown("Zamówienie zostanie wysłane po zapłaceniu", 3, "Dalej")));
        assert!(!asks(&shown("Do you want to permanently delete this file?", 0, "Cancel")));
        assert!(!asks(&shown("Do you want to permanently delete this file?", 0, "Search")));
        // An `OK` says nothing by itself, so it asks under every text. The one of a question may be a picture, or out of sight.
        assert!(asks(&shown("Pick a color", 12, "OK")) && !asks(&shown("Pick a color", 12, "Next")));
        // What is ticked counts, and what stands in a button with no name of its own.
        assert!(asks(&page(vec![node(4, Kind::CheckBox, "Delete my files too", vec![]), button("OK")])));
        assert!(asks(&page(vec![text(4, "Usunąć?"), node(9, Kind::Button, "", vec![text(10, "OK")])])));
        assert!(asks(&page(vec![node(9, Kind::Button, "", vec![text(10, "Usuń")])])));
    }

    #[test]
    fn what_was_not_read_may_be_a_question() {
        for (kind, name) in [
            (Kind::Button, "Next"),
            (Kind::Button, "Save"),
            (Kind::Button, "Cancel"),
            (Kind::Link, "Kontakt"),
            (Kind::MenuItem, "Plik"),
        ] {
            let root = page(vec![text(4, "Pick a color"), node(9, kind, name, vec![])]);
            let around = |is_whole| Around { root: &root, title: "", is_dialog: false, is_whole };
            assert!(asks_first(&around(false), 9, "", Press::Invoke), "{name}");
            assert!(!asks_first(&around(true), 9, "", Press::Invoke), "{name}");
        }
        // A tab, and what only chooses a line, starts nothing in such a window either.
        let root = page(vec![node(9, Kind::Item, "Faktura 7", vec![])]);
        let around = |is_whole| Around { root: &root, title: "", is_dialog: false, is_whole };
        assert!(!asks_first(&around(false), 9, "", Press::Select));
        let letter = |value: Option<String>, visible: Option<&str>| {
            let visible = visible.map(String::from);
            page(vec![Node { value, visible, ..node(4, Kind::Document, "", vec![]) }, button("Next")])
        };
        assert!(asks(&letter(None, None)) && asks(&letter(None, Some("Ala"))));
        assert!(asks(&letter(Some("a ".repeat(MAX_SEARCHED)), None)));
        assert!(!asks(&letter(Some("Ala".into()), None)) && !asks(&letter(None, Some(""))));
        // The element itself is not there.
        assert!(asks_first(&around(true), 77, "", Press::Invoke));
    }

    #[test]
    fn a_button_that_tells_nothing_asks() {
        for kind in [Kind::Button, Kind::Link, Kind::Other, Kind::Image, Kind::Group] {
            for name in ["", " ", "...", "\u{e74d}", "\u{1f5d1}", "D\u{435}lete", "Удалить"] {
                assert!(asks(&page(vec![node(9, kind, name, vec![])])), "{kind:?} {name:?}");
            }
        }
        // The hint, or the text in it, tells what the sign means.
        let root = page(vec![button("\u{e72c}")]);
        let around = Around { root: &root, title: "", is_dialog: false, is_whole: true };
        assert!(!asks_first(&around, 9, "Refresh", Press::Invoke) && asks_first(&around, 9, "Usuwa", Press::Invoke));
        assert!(!asks(&page(vec![node(9, Kind::Button, "", vec![text(10, "Szukaj")])])));
        // The cross of a question closes it.
        let root = page(vec![dialog("Usunąć?", vec![button("\u{d7}")])]);
        let around = Around { root: &root, title: "", is_dialog: false, is_whole: true };
        assert!(!asks_first(&around, 9, "Zamknij", Press::Invoke) && asks_first(&around, 9, "", Press::Invoke));
    }

    #[test]
    fn ordinary_presses_go_without_a_question() {
        for (kind, name) in [
            (Kind::Button, "Zapisz"),
            (Kind::Button, "Search"),
            (Kind::Button, "7"),
            (Kind::Link, "Kontakt"),
            (Kind::Link, "Moje zamówienia"),
            (Kind::MenuItem, "Otwórz"),
            (Kind::Item, "Faktura 7"),
            (Kind::Group, "Search"),
        ] {
            assert!(!asks(&page(vec![text(4, "Witaj"), node(9, kind, name, vec![])])), "{kind:?} {name}");
        }
    }

    #[test]
    fn a_button_nobody_knows_asks() {
        // Slang, and languages no list here speaks.
        for name in ["Do it", "Go", "Run", "Release funds", "Verwijderen", "Invia", "Skicka", "Odeslat", "Save and verwijder"] {
            for kind in [Kind::Button, Kind::Group, Kind::Image, Kind::Text, Kind::Other] {
                assert!(asks(&page(vec![node(9, kind, name, vec![])])), "{kind:?} {name}");
            }
        }
        // The text in it says something else than its name.
        let with = |inner: &str| page(vec![node(9, Kind::Button, "Open", vec![text(10, inner)])]);
        assert!(asks(&with("Verwijderen")) && !asks(&with("Open")) && !asks(&with("3")));
    }

    #[test]
    fn a_refusal_asks_where_it_is_the_act() {
        for (question, name) in
            [("Cancel your order?", "Cancel"), ("Anulować rezerwację?", "Anuluj"), ("Konto schließen?", "Schließen")]
        {
            for root in
                [page(vec![dialog("", vec![text(6, question), button(name)])]), page(vec![dialog(question, vec![button(name)])])]
            {
                assert!(asks(&root), "{question}");
            }
        }
        // The text in the button is its name and asks nothing.
        assert!(!asks(&page(vec![dialog("Pick a color", vec![node(9, Kind::Button, "Cancel", vec![text(10, "Cancel")])])])));
    }

    #[test]
    fn a_window_that_is_a_question() {
        let root = node(1, Kind::Window, "", vec![button("OK")]);
        let next = node(1, Kind::Window, "", vec![button("Next")]);
        let of = |root, title| asks_first(&Around { root, title, is_dialog: true, is_whole: true }, 9, "", Press::Invoke);
        assert!(of(&root, "Usuwanie plików") && of(&root, "Informacja"));
        assert!(of(&next, "Usuwanie plików") && !of(&next, "Informacja"));
    }
}
