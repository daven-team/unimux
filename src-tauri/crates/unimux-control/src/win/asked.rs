//! What the user is asked before an act, and what the yes is bound to. Pure, but for the texts everything is as it was read.

use sha2::{Digest, Sha256};

use crate::helper::Asked;
use crate::model::{About, Lost, MAX_ASKED, MAX_QUESTION};
use crate::policy;
use crate::text::{self, Kind, Node};

/// The beginning of a text that would be gone.
const MAX_LOST: usize = 200;
/// Windows tells so many characters of a classic field (with an end that is none), and not that there are more.
const MAX_TOLD: usize = 4095;

/// The element an act is for, in the window it was read in.
pub struct Around<'a> {
    pub root: &'a Node,
    pub title: &'a str,
    /// The window itself is a question.
    pub is_dialog: bool,
    /// From the window to the element, both with it.
    pub way: Vec<&'a Node>,
}

impl<'a> Around<'a> {
    pub fn new(root: &'a Node, title: &'a str, is_dialog: bool, number: u32) -> Self {
        let mut way = Vec::new();
        way_to(root, number, &mut way);
        Self { root, title, is_dialog, way }
    }

    pub fn element(&self) -> Option<&'a Node> {
        self.way.last().copied()
    }

    /// The question the element stands in: the outer one, when there are two.
    fn question(&self) -> Option<&'a Node> {
        if self.is_dialog { Some(self.root) } else { self.way.iter().find(|node| node.is_dialog).copied() }
    }

    /// The window and the act as one number: a yes of the user counts only for the same one. `OK` is the name of the button
    /// under every question, and a line of a list may be about another record a moment later. Only a clock may go on.
    pub fn digest(&self, act: &str) -> String {
        fn add(hash: &mut Sha256, text: &str) {
            hash.update((text.len() as u64).to_le_bytes());
            hash.update(text.as_bytes());
        }
        fn all(hash: &mut Sha256, node: &Node, may_go_on: bool) {
            if matches!(node.kind, Kind::Scenery | Kind::Progress) {
                return;
            }
            let may_go_on = may_go_on && !is_record(node.kind) && !node.is_dialog;
            hash.update(node.number.to_le_bytes());
            hash.update([node.kind as u8, u8::from(node.is_selected), u8::from(node.is_enabled)]);
            hash.update([node.is_on, node.is_open].map(|state| state.map_or(2, u8::from)));
            hash.update((node.children.len() as u64).to_le_bytes());
            add(hash, if may_go_on && node.kind == Kind::Text && is_clock(&node.name) { ":" } else { &node.name });
            for text in [Some(&node.id), Some(&node.help), node.value.as_ref(), node.visible.as_ref()] {
                hash.update([u8::from(text.is_some())]);
                add(hash, text.map_or("", String::as_str));
            }
            node.children.iter().for_each(|child| all(hash, child, may_go_on));
        }
        let mut hash = Sha256::new();
        add(&mut hash, act);
        add(&mut hash, self.title);
        hash.update(self.element().map_or(0, |element| element.number).to_le_bytes());
        // The clock may be what is pressed.
        if let Some(element) = self.element() {
            all(&mut hash, element, false);
        }
        all(&mut hash, self.root, !self.is_dialog);
        hex(hash)
    }

    /// The question for the user: the name as it is drawn, the texts of the question it stands in, the line of its list.
    pub fn asked(&self, (label, help): (&str, &str), typed: Option<&str>, digest: String) -> Asked {
        let mut shown = Shown::default();
        let (element, window) = (shown.name(label), shown.name(self.title));
        // The name a programmer gave is no hint: nobody can read anything from it.
        let hint = Some(help).filter(|hint| !policy::is_wordless(hint) && *hint != label).map(|hint| shown.name(hint));
        let mut told = Told::default();
        let own = self.element().map_or(0, |element| element.number);
        let row = self.row().map(|row| told.row(row, own)).filter(|row| !policy::is_wordless(row));
        let row = row.map(|row| shown.name(&row));
        told.texts.clear();
        if let Some(question) = self.question() {
            told.all(question, own);
        }
        let question = shown.question(&told.texts);
        let is_code = |node: &Node| typed.is_some() && policy::may_be_secret_field(&node.name, &node.id);
        let about = About {
            window,
            question,
            hint,
            row,
            typed: typed.map(String::from),
            is_cut: shown.is_cut || told.is_cut,
            may_be_secret: told.may_be_secret || self.element().is_some_and(is_code),
            ..About::default()
        };
        Asked { element, about, digest }
    }

    /// The line of a list the element stands in. A cell may call itself a line too, so it is the outer one in the list. In a
    /// tree the lines stand in each other, and there it is the inner one.
    fn row(&self) -> Option<&'a Node> {
        let (_, holders) = self.way.split_last()?;
        let is_end = |kind: Kind| matches!(kind, Kind::List | Kind::Table | Kind::Tree | Kind::Document | Kind::Window);
        let mut lines = holders.iter().rev().take_while(|node| !is_end(node.kind)).filter(|node| is_record(node.kind)).copied();
        let inner = lines.next()?;
        if inner.kind == Kind::TreeItem {
            return Some(inner);
        }
        Some(lines.take_while(|node| node.kind != Kind::TreeItem).last().unwrap_or(inner))
    }
}

pub fn hex(hash: Sha256) -> String {
    hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect()
}

fn is_record(kind: Kind) -> bool {
    matches!(kind, Kind::Item | Kind::Row | Kind::TreeItem)
}

/// A clock or the time of a film: it goes on while the user thinks.
fn is_clock(text: &str) -> bool {
    let is_part = |c: char| c.is_ascii_digit() || matches!(c, ':' | ' ' | '/');
    text.contains(':') && text.chars().count() <= 20 && text.chars().all(is_part)
}

/// The nodes from the window to the one with this number, both with it; empty when it is not there.
fn way_to<'a>(node: &'a Node, number: u32, way: &mut Vec<&'a Node>) -> bool {
    way.push(node);
    if node.number == number || node.children.iter().any(|child| way_to(child, number, way)) {
        return true;
    }
    way.pop();
    false
}

/// The texts in an element: many buttons have no name of their own and only a text inside.
pub fn texts_in(node: &Node) -> Vec<&str> {
    let mut parts = Vec::new();
    parts_of(node, false, &mut parts);
    let is_text = |part: &&&Node| matches!(part.kind, Kind::Text | Kind::Image | Kind::Header) && !part.name.trim().is_empty();
    parts.iter().filter(is_text).map(|part| part.name.as_str()).collect()
}

/// Everything in an element. `own_only` leaves out what can be pressed by itself: a line of a list holds the buttons of the
/// line, and to choose the line presses none of them.
fn parts_of<'a>(node: &'a Node, own_only: bool, out: &mut Vec<&'a Node>) {
    use Kind::*;
    for child in &node.children {
        let is_other = matches!(
            child.kind,
            Button | Link | MenuItem | CheckBox | Radio | Tab | Choice | Field | Slider | Item | Row | TreeItem
        );
        if !(own_only && is_other) {
            out.push(child);
            parts_of(child, own_only, out);
        }
    }
}

/// Whether a press shows or copies a password, a key or a code: by its name, its hint, its id, or by what stands in it.
pub fn is_reveal(element: &Node) -> bool {
    let of = |node: &Node| policy::is_reveal(&node.name) || policy::is_reveal(&node.help) || policy::is_reveal_id(&node.id);
    let mut parts = Vec::new();
    parts_of(element, true, &mut parts);
    of(element) || policy::is_reveal(&texts_in(element).join(" ")) || parts.into_iter().any(of)
}

/// The texts around an element, as the user reads them in the window.
#[derive(Default)]
struct Told {
    texts: Vec<String>,
    /// Something is hidden from the user that stands open in the window.
    is_cut: bool,
    may_be_secret: bool,
}

impl Told {
    /// A box with its tick, a field with what is in it, a button in brackets.
    fn one(&mut self, node: &Node) {
        use Kind::*;
        let name = node.name.trim();
        let value = if node.is_secret() { Some("***") } else { node.value.as_deref().or(node.visible.as_deref()) };
        let value = value.filter(|value| !value.trim().is_empty());
        let mark = if node.is_selected && is_record(node.kind) { "> " } else { "" };
        let line = match (node.kind, value) {
            (CheckBox | Radio, _) => {
                let is_on = node.is_on.or((node.kind == Radio || node.is_selected).then_some(node.is_selected));
                format!("[{}] {name}", is_on.map_or("?", |is_on| if is_on { "x" } else { " " }))
            }
            (Button | MenuItem | Tab, _) if !name.is_empty() => format!("[{name}]"),
            (_, Some(value)) if name.is_empty() || value.trim() == name => format!("{mark}{value}"),
            (_, Some(value)) => format!("{mark}{name}: {value}"),
            (_, None) => format!("{mark}{name}"),
        };
        // The dots of a field for passwords are all the user sees too. A field that is hidden for its name stands there open, and
        // nobody agrees to what is kept from them.
        self.is_cut |= node.is_secret() && !node.is_password || node.misses_value;
        self.may_be_secret |= value.is_some() && (node.is_secret() || node.may_be_code());
        if !policy::is_wordless(&line) && !self.texts.contains(&line) {
            self.texts.push(line);
        }
    }

    /// Everything that stands in `node`, without the element itself.
    fn all(&mut self, node: &Node, element: u32) {
        if matches!(node.kind, Kind::Scenery | Kind::Progress | Kind::TitleBar) || node.number == element && element != 0 {
            return;
        }
        self.one(node);
        node.children.iter().for_each(|child| self.all(child, element));
    }

    /// A line of a list. The lines below one of a tree have their own.
    fn row(&mut self, line: &Node, element: u32) -> String {
        self.one(line);
        for child in &line.children {
            if !(line.kind == Kind::TreeItem && is_record(child.kind)) {
                self.all(child, element);
            }
        }
        // Many programs give a line the texts of its cells as the name.
        let whole = self.texts.first().cloned().unwrap_or_default();
        let is_said = |text: &str| whole.split([',', ';', '\t', '\n']).any(|part| part.trim() == text);
        self.texts
            .iter()
            .enumerate()
            .filter(|(at, text)| *at == 0 || !is_said(text))
            .map(|(_, text)| text.as_str())
            .collect::<Vec<_>>()
            .join(", ")
    }
}

/// The words of another program in a question, and whether one of them is not shown as it stands there: cut, or masked.
#[derive(Default)]
pub struct Shown {
    pub is_cut: bool,
}

impl Shown {
    fn text(&mut self, text: &str, max: usize) -> String {
        let (text, is_cut) = text::asked_text(text, max);
        self.is_cut |= is_cut;
        text
    }

    pub fn name(&mut self, name: &str) -> String {
        self.text(name, MAX_ASKED)
    }

    /// The texts of the question, as many as a user reads.
    fn question(&mut self, texts: &[String]) -> Vec<String> {
        let mut left = MAX_QUESTION;
        let mut out = Vec::new();
        for text in texts {
            if left == 0 {
                self.is_cut = true;
                break;
            }
            let text = self.text(text, left);
            left -= text.chars().count().min(left);
            out.push(text);
        }
        out
    }
}

/// The text in a field: a document may tell its value as empty, and shows one.
pub fn old_text<'a>(value: &'a str, node: &'a Node) -> &'a str {
    let all = [Some(value), node.value.as_deref(), node.visible.as_deref()].into_iter().flatten();
    all.reduce(|a, b| if b.trim().len() > a.trim().len() { b } else { a }).unwrap_or(value)
}

/// What the user hears of a text that would be gone. One that may be a code is not told: it stands in the field.
pub fn lost(old: &str, node: &Node) -> Lost {
    let is_code = node.is_secret() || node.may_be_code();
    let text = if is_code { "***".into() } else { text::asked_text(old, MAX_LOST).0 };
    Lost { text, length: old.trim_end().chars().count(), is_least: old.chars().nth(MAX_TOLD - 1).is_some() }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(number: u32, kind: Kind, name: &str, children: Vec<Node>) -> Node {
        Node { number, kind, name: name.into(), children, ..Node::default() }
    }

    fn field(name: &str, value: &str) -> Node {
        Node { value: Some(value.into()), ..node(20, Kind::Field, name, vec![]) }
    }

    fn text(text: &str) -> Node {
        node(6, Kind::Text, text, vec![])
    }

    fn button(name: &str) -> Node {
        node(9, Kind::Button, name, vec![])
    }

    fn window(children: Vec<Node>) -> Node {
        node(1, Kind::Window, "", children)
    }

    fn question(children: Vec<Node>) -> Node {
        window(vec![text("Za pytaniem"), Node { is_dialog: true, ..node(5, Kind::Group, "Uwaga", children) }])
    }

    /// What the user reads before a press on number 9 in this window.
    fn read(root: &Node) -> About {
        let around = Around::new(root, "Okno", false, 9);
        let element = around.element().unwrap();
        around.asked((&element.name, &element.help), None, String::new()).about
    }

    #[test]
    fn the_whole_question_is_read_before_a_yes() {
        let ticked = Node { is_on: Some(true), ..node(21, Kind::CheckBox, "Tak\u{17c}e kopie", vec![]) };
        let chosen = Node { is_selected: true, ..node(25, Kind::Item, "raport.pdf", vec![]) };
        let inside = vec![
            text("Usun\u{105}\u{107} 3 pliki?"),
            ticked,
            field("Kwota", "500"),
            Node { kind: Kind::Choice, ..field("Konto", "Firma") },
            node(22, Kind::Item, "umowa.pdf", vec![]),
            chosen,
            node(24, Kind::Button, "Anuluj", vec![]),
            button("Usu\u{144}"),
        ];
        let told = [
            "Uwaga",
            "Usun\u{105}\u{107} 3 pliki?",
            "[x] Tak\u{17c}e kopie",
            "Kwota: 500",
            "Konto: Firma",
            "umowa.pdf",
            "> raport.pdf",
            "[Anuluj]",
        ];
        let about = read(&question(inside.clone()));
        assert_eq!((about.question, about.is_cut), (told.map(String::from).to_vec(), false));
        // A question that is a window of its own.
        let root = window(inside);
        let asked = Around::new(&root, "Uwaga", true, 9).asked(("Usu\u{144}", ""), None, String::new());
        assert_eq!(asked.about.question, told[1..]);
        // Without a question the picture says what stands around.
        assert!(read(&window(vec![text("Witaj"), button("OK")])).question.is_empty());
        // More than a user reads: there is no yes.
        let long = (0..200).map(|at| node(30 + at, Kind::Item, &format!("umowa numer {at} z klientem"), vec![]));
        let about = read(&question(long.chain([button("Usu\u{144}")]).collect()));
        assert!(about.is_cut && about.question.iter().map(String::len).sum::<usize>() < 2 * MAX_QUESTION);
    }

    #[test]
    fn the_line_of_a_list_is_told() {
        let line =
            |children| window(vec![node(4, Kind::Table, "Klienci", vec![node(5, Kind::Row, "Jan, Krak\u{f3}w", children)])]);
        let cells = || vec![text("Jan"), text("Krak\u{f3}w")];
        let of = |root: &Node| read(root).row;
        assert_eq!(of(&line(cells().into_iter().chain([button("Usu\u{144}")]).collect())).as_deref(), Some("Jan, Krak\u{f3}w"));
        let more = [field("Kwota", "500"), node(7, Kind::Row, "Akcje", vec![button("Usu\u{144}")])];
        let about = read(&line(cells().into_iter().chain(more).collect()));
        assert_eq!(about.row.as_deref(), Some("Jan, Krak\u{f3}w, Kwota: 500, Akcje"));
        assert_eq!(of(&window(vec![button("Usu\u{144}")])), None);
        // In a tree the inner one.
        let branch = node(7, Kind::TreeItem, "Umowy", vec![button("Usu\u{144}"), node(8, Kind::TreeItem, "Stare", vec![])]);
        let tree = window(vec![node(4, Kind::Tree, "", vec![node(5, Kind::TreeItem, "Archiwum", vec![branch])])]);
        assert_eq!(of(&tree).as_deref(), Some("Umowy"));
    }

    #[test]
    fn what_is_not_shown_whole_offers_no_yes() {
        let long = "bardzo d\u{142}ugi tekst ".repeat(400);
        let key = "sk-ant-api03-AbCdEf0123456789AbCdEf0123456789";
        let line = |name: &str| window(vec![node(4, Kind::List, "", vec![node(5, Kind::Row, name, vec![button("OK")])])]);
        for (root, is_cut) in [
            (question(vec![text(&format!("Usun\u{105}\u{107}? {long}")), button("OK")]), true),
            (question(vec![text(&format!("Usun\u{105}\u{107} klucz {key}?")), button("OK")]), true),
            (question(vec![text("Usun\u{105}\u{107}?"), button(&format!("OK {long}"))]), true),
            (question(vec![Node { misses_value: true, ..field("Kwota", "") }, button("OK")]), true),
            (line(&long[..700]), true),
            (line(&format!("Klucz {key}")), true),
            (line("Jan"), false),
            (window(vec![Node { help: long.clone(), ..button("OK") }]), true),
            // What is hidden in a field for passwords is hidden on the screen too.
            (question(vec![Node { is_password: true, ..field("Has\u{142}o", "") }, button("OK")]), false),
            // What is hidden only for its name stands there open.
            (question(vec![field("API key", "a1"), button("OK")]), true),
        ] {
            let about = read(&root);
            assert_eq!(about.is_cut, is_cut, "{about:?}");
            assert!(!format!("{about:?}").contains(key) && !format!("{about:?}").contains("a1"), "{about:?}");
        }
    }

    #[test]
    fn a_question_with_a_code_in_it_says_so() {
        for (told, is_code) in
            [(field("", "493817"), true), (field("Kod pocztowy", "45-061"), true), (field("Temat", "Umowa"), false)]
        {
            assert_eq!(read(&question(vec![told, button("OK")])).may_be_secret, is_code);
        }
        for (name, is_code) in [("", true), ("Kwota", false)] {
            let root = window(vec![field(name, "")]);
            let asked = Around::new(&root, "Okno", false, 20).asked((name, ""), Some("4938"), String::new());
            assert_eq!(asked.about.may_be_secret, is_code, "{name}");
        }
    }

    /// The app shows them as what they are: a mark that turns the direction makes another text of it.
    #[test]
    fn a_typed_text_keeps_the_characters_nobody_sees() {
        let root = window(vec![field("Kwota", "")]);
        let typed = "Przelew\u{202e} 100\u{200b}";
        let asked = Around::new(&root, "Okno", false, 20).asked(("Kwota", ""), Some(typed), String::new());
        assert_eq!(asked.about.typed.as_deref(), Some(typed));
    }

    #[test]
    fn a_name_of_a_programmer_is_no_hint() {
        let of = |button: Node| read(&window(vec![button])).hint;
        assert_eq!(of(Node { id: "btnDelete".into(), ..button("Dalej") }), None);
        assert_eq!(of(Node { help: "Usuwa konto".into(), ..button("Dalej") }).as_deref(), Some("Usuwa konto"));
        assert_eq!(of(Node { help: "Dalej".into(), ..button("Dalej") }), None);
    }

    /// Each of these is another target, so the yes for the first one is void.
    #[test]
    fn a_yes_is_for_what_stood_there() {
        type Change = fn(&mut Node);
        let root = || {
            let list = node(4, Kind::List, "Pliki", vec![node(5, Kind::Item, "umowa.pdf", vec![])]);
            window(vec![text("Usun\u{105}\u{107}?"), list, field("Do", "Jan"), text("12:41"), button("OK")])
        };
        let of = |root: &Node, title: &str, act: &str| Around::new(root, title, false, 9).digest(act);
        let asked = of(&root(), "Okno", "Invoke");
        assert_eq!(asked, of(&root(), "Okno", "Invoke"));
        assert_ne!(asked, of(&root(), "Inne", "Invoke"));
        assert_ne!(asked, of(&root(), "Okno", "Toggle"));
        let changes: [Change; 11] = [
            |r| r.children[0].name = "Zap\u{142}aci\u{107}?".into(),
            |r| r.children[1].children[0].name = "archiwum.zip".into(),
            |r| r.children[1].children[0].is_selected = true,
            |r| r.children[1].children[0].number = 50,
            |r| _ = r.children[1].children.pop(),
            |r| r.children[2].value = Some("Anna".into()),
            |r| r.children[2].value = None,
            |r| r.children[4].name = "Tak".into(),
            |r| r.children[4].help = "Usuwa konto".into(),
            |r| r.children[4].id = "delete".into(),
            |r| r.children[4].is_on = Some(true),
        ];
        for (nth, change) in changes.into_iter().enumerate() {
            let mut other = root();
            change(&mut other);
            assert_ne!(asked, of(&other, "Okno", "Invoke"), "{nth}");
        }
        // A clock goes on, but not in a question: there the time may be what is asked about.
        let mut later = root();
        later.children[3].name = "12:42".into();
        assert_eq!(asked, of(&later, "Okno", "Invoke"));
        let at = |time: &str| of(&question(vec![text(time), button("OK")]), "Okno", "Invoke");
        assert_ne!(at("12:41"), at("12:42"));
    }

    #[test]
    fn the_text_that_would_be_gone_is_told() {
        let document = |name: &str| Node { is_box: true, ..node(20, Kind::Document, name, vec![]) };
        let of = |value: &str, node: &Node| {
            let lost = lost(old_text(value, node), node);
            (lost.text, lost.length)
        };
        let notes = document("Tre\u{15b}\u{107}");
        assert_eq!(of("Umowa najmu, 14 stron pracy", &notes), ("Umowa najmu, 14 stron pracy".into(), 27));
        let long = "s\u{142}owo ".repeat(200);
        let (text, length) = of(&long, &notes);
        assert!(text.starts_with("s\u{142}owo") && text.ends_with("...") && text.chars().count() <= 203 && length == 1199);
        assert!([4094, 4095, 9000].map(|count| lost(&"a".repeat(count), &notes).is_least) == [false, true, true]);
        // The program tells the value as empty, and shows a text.
        let shows = Node { visible: Some("Umowa".into()), ..notes };
        assert_eq!(of("", &shows), ("Umowa".into(), 5));
        for name in ["Kod pocztowy", "Klucz", ""] {
            assert_eq!(of("493817", &document(name)), ("***".into(), 6), "{name}");
        }
    }

    #[test]
    fn what_shows_a_password_is_one() {
        for name in [
            "Show password",
            "Poka\u{17c} has\u{142}o",
            "Passwort anzeigen",
            "Afficher le mot de passe",
            "Mostrar contrase\u{f1}a",
            "Exibir senha",
            "View recovery phrase",
            "Show private key",
            "Copy password",
            "Toggle password visibility",
        ] {
            assert!(is_reveal(&button(name)) && is_reveal(&node(9, Kind::Button, "", vec![text(name)])), "{name}");
            assert!(is_reveal(&Node { help: name.into(), ..button("\u{e7b3}") }), "{name}");
        }
        assert!(is_reveal(&Node { id: "togglePassword".into(), ..button("") }));
        for name in ["Change password", "Forgot password?", "Show details", "Copy link", "Verify password", ""] {
            assert!(!is_reveal(&button(name)), "{name}");
        }
    }
}
