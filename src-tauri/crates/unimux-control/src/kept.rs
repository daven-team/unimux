//! What a window tells beside a name that says it is a password or a code: the cell under `Password`, the line `PIN` with its
//! value. A field is judged by its own name ([`Node::is_secret`]); here the same rule reaches every other element. Pure.

use crate::policy;
use crate::text::{Kind, Node};
use crate::typed;

/// A shorter value is hidden where it stands, and nowhere else.
const SHORTEST: usize = 3;
const MASK: &str = "***";

/// Takes the secrets out of a window. The numbers of the elements nobody may see or use for it.
pub fn keep_back(root: &mut Node) -> Vec<u32> {
    let mut out = Vec::new();
    under_columns(root);
    named(root, &mut Vec::new(), &mut out);
    out
}

/// The same for lines out of sight, that were read without their list: a column of the window may be theirs.
pub fn keep_back_lines(lines: &mut [Node], window: &Node) {
    let mut all = Vec::new();
    heads(window, &mut all);
    all.retain(|names| names.iter().any(|name| policy::is_secret_field(name, "")));
    for line in lines {
        if is_line(line.kind) {
            all.iter().for_each(|names| under(line, names));
        }
        keep_back(line);
    }
}

/// Whether the window has a column whose cells are secrets.
pub fn has_secret_column(window: &Node) -> bool {
    let mut all = Vec::new();
    heads(window, &mut all);
    all.iter().flatten().any(|name| policy::is_secret_field(name, ""))
}

fn is_line(kind: Kind) -> bool {
    matches!(kind, Kind::Item | Kind::Row | Kind::TreeItem)
}

/// The names of the columns, where this is the line that names them.
fn names_of(node: &Node) -> Option<Vec<String>> {
    let can_hold = matches!(node.kind, Kind::Header | Kind::Group | Kind::Other) || is_line(node.kind);
    let cells = || node.children.iter().filter(|cell| cell.kind != Kind::Scenery);
    (can_hold && cells().next().is_some() && cells().all(|cell| cell.kind == Kind::Header)).then(|| cells().map(said).collect())
}

fn heads(node: &Node, out: &mut Vec<Vec<String>>) {
    match names_of(node) {
        Some(names) => out.push(names),
        None => node.children.iter().for_each(|child| heads(child, out)),
    }
}

/// The name of an element, or the texts in it.
fn said(node: &Node) -> String {
    match node.name.trim() {
        "" => node.children.iter().map(said).collect::<Vec<_>>().join(" ").trim().into(),
        name => name.into(),
    }
}

/// Gives the cells of each table the names of their columns.
fn under_columns(node: &mut Node) {
    /// The first names in a table are the ones of its lines; a table in it has its own.
    fn first(node: &Node) -> Option<Vec<String>> {
        let inner = node.children.iter().filter(|child| !matches!(child.kind, Kind::Table | Kind::List | Kind::Tree));
        names_of(node).or_else(|| inner.into_iter().find_map(first))
    }
    fn lines(node: &mut Node, names: &[String]) {
        for child in &mut node.children {
            if is_line(child.kind) {
                under(child, names);
            }
            // What stands in a line is a cell, but for the branches of a tree.
            if !matches!(child.kind, Kind::Table | Kind::List | Kind::Item | Kind::Row) {
                lines(child, names);
            }
        }
    }
    if matches!(node.kind, Kind::Table | Kind::List | Kind::Tree)
        && let Some(names) = first(node)
    {
        lines(node, &names);
    }
    node.children.iter_mut().for_each(under_columns);
}

fn under(line: &mut Node, names: &[String]) {
    if names_of(line).is_some() {
        return;
    }
    let is_secret = |name: &String| policy::is_secret_field(name, "");
    let is_branch = line.kind == Kind::TreeItem;
    let is_cell = move |child: &Node| child.kind != Kind::Scenery && !(is_branch && child.kind == Kind::TreeItem);
    let count = line.children.iter().filter(|child| is_cell(child)).count();
    if count == 0 && names.first().is_some_and(is_secret) {
        // Only its first cell is told, as its name.
        as_value(line, &names[0]);
        line.is_kept = true;
    }
    // Without a cell for each column nobody can say which one it is.
    let is_known = count == names.len();
    if !is_known && !names.iter().any(is_secret) {
        return;
    }
    for (at, cell) in line.children.iter_mut().filter(|child| is_cell(child)).enumerate() {
        let name = names.get(at).filter(|_| is_known).map_or("", String::as_str);
        if policy::is_secret_field(name, "") {
            as_value(cell, name);
            cell.is_kept = true;
        } else if is_known && policy::is_telling(name) && policy::may_be_secret_field(name, "") {
            as_value(cell, name);
        } else if !is_known && !matches!(cell.kind, Kind::Button | Kind::Link | Kind::MenuItem | Kind::CheckBox | Kind::Radio) {
            as_value(cell, name);
            cell.is_kept = true;
        }
    }
}

/// A cell as a value with the name of its column, which is what the marks are for: many programs give it its text as the name.
fn as_value(cell: &mut Node, name: &str) {
    if matches!(cell.kind, Kind::Field | Kind::Choice) {
        return;
    }
    let texts = take_texts(cell);
    if cell.value.as_deref().is_none_or(|value| value.trim().is_empty()) {
        cell.value = Some(if cell.name.trim().is_empty() { texts.join(" ") } else { cell.name.clone() });
    }
    if matches!(cell.kind, Kind::Text | Kind::Group) {
        cell.kind = Kind::Other;
    }
    if name.is_empty() || !cell.name.contains(name) || cell.value.as_deref() == Some(cell.name.as_str()) {
        cell.name = name.into();
    }
}

/// Takes the plain texts out of an element.
fn take_texts(node: &mut Node) -> Vec<String> {
    let mut out = Vec::new();
    for mut child in std::mem::take(&mut node.children) {
        if child.kind == Kind::Text {
            out.push(child.name);
        } else {
            out.extend(take_texts(&mut child));
            node.children.push(child);
        }
    }
    out
}

/// Empties what is secret by its name or its column, and takes the same texts out of the line around it. `found` are the
/// secrets of the line.
fn named(node: &mut Node, found: &mut Vec<String>, out: &mut Vec<u32>) {
    if node.is_kept || node.has_line_value() && node.is_secret() {
        texts(node, found);
        node.is_kept = true;
        node.children.clear();
        (node.value, node.visible) = (None, None);
        without(node, found);
        out.push(node.number);
        return;
    }
    if !is_line(node.kind) {
        node.children.iter_mut().for_each(|child| named(child, found, out));
        return;
    }
    let mut own = Vec::new();
    node.children.iter_mut().for_each(|child| named(child, &mut own, out));
    if !own.is_empty() {
        everywhere(node, &own, out);
        found.append(&mut own);
    }
}

/// What an element tells beside its name, and the plain texts in it.
fn texts(node: &Node, out: &mut Vec<String>) {
    for text in node.value.iter().chain(&node.visible).chain(Some(&node.name).filter(|_| node.kind == Kind::Text)) {
        let text = text.trim();
        if text.chars().count() >= SHORTEST && text != MASK {
            out.push(text.into());
        }
    }
    node.children.iter().for_each(|child| texts(child, out));
}

fn without(node: &mut Node, codes: &[String]) -> bool {
    let mut has_any = false;
    for text in [Some(&mut node.name), node.value.as_mut(), node.visible.as_mut()].into_iter().flatten() {
        if let Some(new) = typed::without(text, codes, MASK) {
            (*text, has_any) = (new, true);
        }
    }
    has_any
}

/// Whether something in it is kept back already: only then its own place needs no cover.
fn everywhere(node: &mut Node, codes: &[String], out: &mut Vec<u32>) -> bool {
    let mut is_covered = node.is_kept;
    for child in &mut node.children {
        is_covered |= everywhere(child, codes, out);
    }
    if without(node, codes) && !is_covered {
        out.push(node.number);
        is_covered = true;
    }
    is_covered
}

/// The numbers of the elements that tell one of `codes`, or something that may be a code: a picture shows none of them.
pub fn places_of_codes(root: &Node, codes: &[String]) -> Vec<u32> {
    fn all(node: &Node, codes: &[String], out: &mut Vec<u32>) {
        let has_code = |text: &String| typed::without(&typed::one_line(text), codes, MASK).is_some();
        let has_value = [&node.value, &node.visible].into_iter().flatten().any(|value| !value.trim().is_empty());
        let mut told = [Some(&node.name), node.value.as_ref(), node.visible.as_ref()].into_iter().flatten();
        if told.any(has_code) || has_value && node.may_be_code() {
            out.push(node.number);
        }
        node.children.iter().for_each(|child| all(child, codes, out));
    }
    let mut out = Vec::new();
    all(root, codes, &mut out);
    out
}

#[cfg(test)]
mod tests {
    use unimux_chat::typed::kept_screen;

    use super::*;
    use crate::text::lines;

    fn node(number: u32, kind: Kind, name: &str, children: Vec<Node>) -> Node {
        Node { number, kind, name: name.into(), children, ..Node::default() }
    }

    fn told(number: u32, kind: Kind, name: &str, value: &str) -> Node {
        Node { value: Some(value.into()), ..node(number, kind, name, vec![]) }
    }

    /// What the agent reads, with the numbers of what no picture shows.
    fn read(children: Vec<Node>) -> (String, Vec<u32>) {
        let mut root = node(1, Kind::Window, "", children);
        let mut hidden = keep_back(&mut root);
        hidden.sort_unstable();
        let lines: Vec<String> = lines(&root).into_iter().map(|line| line.text).collect();
        (lines.join("\n"), hidden)
    }

    #[test]
    fn a_value_named_a_password_is_read_out_by_no_kind_of_element() {
        let kinds = [Kind::Row, Kind::Item, Kind::TreeItem, Kind::Other, Kind::Slider];
        for kind in kinds {
            for name in ["Has\u{142}o Wiersz 0", "Kod Wiersz 0", "Password", "Kennwort Zeile 0", "Best\u{e4}tigungscode", "PIN"] {
                let mut inner = told(9, kind, name, "zima2026");
                inner.children.push(node(10, Kind::Text, "zima2026", vec![]));
                let (text, hidden) = read(vec![inner]);
                assert_eq!((text, hidden), (format!("{} \"{name}\" (password, hidden)", kind.word()), vec![9]));
            }
            // Of these nobody can say it: the agent reads them, and no chat keeps them.
            for name in ["", "Kod pocztowy Wiersz 0", "Klucz Wiersz 0", "Schl\u{fc}ssel"] {
                let (text, hidden) = read(vec![told(9, kind, name, "483920")]);
                assert!(text.contains("(may be a code) = \"483920\"") && hidden.is_empty(), "{text}");
                assert!(!kept_screen(&text).contains("483920"), "{text}");
            }
            let (text, hidden) = read(vec![told(9, kind, "Klient Wiersz 0", "BANK 483920")]);
            assert!(kept_screen(&text).ends_with("= \"BANK 483920\"") && hidden.is_empty(), "{text}");
        }
        // The name alone is no value: a line is still used by it.
        let (text, hidden) = read(vec![told(9, Kind::Item, "Zresetuj has\u{142}o", "Zresetuj has\u{142}o")]);
        assert!(text == "item \"Zresetuj has\u{142}o\"" && hidden.is_empty(), "{text}");
    }

    #[test]
    fn the_line_around_a_password_does_not_tell_it() {
        let cells = vec![told(3, Kind::Row, "Klient Wiersz 0", "Jan"), told(4, Kind::Row, "Has\u{142}o Wiersz 0", "zima2026")];
        let line = Node { value: Some("Jan;zima2026".into()), ..node(2, Kind::Row, "Wiersz 0", cells) };
        let (text, hidden) = read(vec![line, node(5, Kind::Button, "Zapisz", vec![])]);
        assert!(!text.contains("zima2026") && text.contains("row \"Wiersz 0\" = \"Jan;***\""), "{text}");
        assert_eq!(hidden, [4]);
        // With a value that may be a code the whole line is one.
        let cells = vec![told(3, Kind::Row, "Kod pocztowy Wiersz 0", "00-950")];
        let line = Node { value: Some("Jan;00-950".into()), ..node(2, Kind::Row, "Wiersz 0", cells) };
        assert!(!kept_screen(&read(vec![line]).0).contains("00-950"));
    }

    fn table(names: &[&str], cells: Vec<Node>, name: &str) -> Node {
        let heads = names.iter().map(|name| node(20, Kind::Header, name, vec![])).collect();
        node(2, Kind::Table, "", vec![node(3, Kind::Header, "", heads), node(4, Kind::Row, name, cells)])
    }

    #[test]
    fn a_column_of_passwords_is_read_out_in_no_kind_of_cell() {
        let text_in = |kind| node(8, kind, "", vec![node(9, Kind::Text, "zima2026", vec![])]);
        for cell in [
            node(8, Kind::Text, "zima2026", vec![]),
            told(8, Kind::Other, "zima2026", "zima2026"),
            told(8, Kind::Other, "", "zima2026"),
            text_in(Kind::Row),
            text_in(Kind::Group),
        ] {
            for name in ["Has\u{142}o", "Password", "Kennwort", "PIN"] {
                let cells = || vec![node(7, Kind::Text, "Jan", vec![]), cell.clone()];
                let (text, hidden) = read(vec![table(&["Klient", name], cells(), "Jan zima2026")]);
                assert!(!text.contains("zima2026") && text.contains("Jan") && hidden == [8], "{text}");
                // A cell more or less: nobody can say which one it is.
                let (text, hidden) = read(vec![table(&["", "Klient", name], cells(), "")]);
                assert!(!text.contains("zima2026") && hidden == [7, 8], "{text}");
            }
            let cells = vec![node(7, Kind::Text, "Jan", vec![]), cell];
            let (text, _) = read(vec![table(&["Klient", "Kod pocztowy"], cells.clone(), "")]);
            assert!(text.contains("zima2026") && !kept_screen(&text).contains("zima2026"), "{text}");
            // Without a name of its own a value may be anything, and there it is marked all the same.
            let is_told = |text: &str| kept_screen(text).contains("zima2026") || text.contains("element (may be a code)");
            let (text, _) = read(vec![table(&["Klient", "Miasto"], cells, "")]);
            assert!(text.contains("zima2026") && is_told(&text), "{text}");
        }
        // A list of the mails about a password has no such column.
        let mail = |at| node(at, Kind::Row, "", vec![node(at + 1, Kind::Text, "Password reset", vec![])]);
        let (text, hidden) = read(vec![node(2, Kind::Table, "", vec![mail(30), mail(40)])]);
        assert!(text.contains("Password reset") && hidden.is_empty(), "{text}");
    }

    #[test]
    fn a_line_out_of_sight_has_the_columns_of_the_window() {
        let window = node(1, Kind::Window, "", vec![table(&["Klient", "Has\u{142}o"], vec![], "")]);
        let cells = vec![node(0, Kind::Text, "Jan", vec![]), node(0, Kind::Text, "zima2026", vec![])];
        let mut lines = [node(0, Kind::Row, "Jan", cells)];
        keep_back_lines(&mut lines, &window);
        assert!(has_secret_column(&window) && !format!("{lines:?}").contains("zima2026"), "{lines:?}");
        assert!(!has_secret_column(&node(1, Kind::Window, "", vec![table(&["Klient"], vec![], "")])));
    }

    #[test]
    fn a_picture_shows_no_code() {
        let root = node(
            1,
            Kind::Window,
            "",
            vec![
                told(2, Kind::Field, "Kod pocztowy:", "493817"),
                told(3, Kind::Field, "Kod pocztowy:", ""),
                told(4, Kind::Field, "Miasto", "Opole"),
                node(5, Kind::Text, "Wpisano  771204", vec![]),
                told(6, Kind::Row, "", "483920"),
            ],
        );
        assert_eq!(places_of_codes(&root, &["771204".into()]), [2, 5, 6]);
        assert_eq!(places_of_codes(&root, &[]), [2, 6]);
    }
}
