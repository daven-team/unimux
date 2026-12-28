//! Which press and which text ask the user every time. Where it cannot be told what a press does, it asks: words may make more
//! of a press, never less, but for the short list of buttons known to be harmless ([`crate::harmless`]).

use std::collections::{HashMap, HashSet};

use sha2::{Digest, Sha256};

use super::tree::Press;
use crate::harmless::{is_known, only_looks};
use crate::model::{MAX_SEARCHED, Why};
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
    /// What is out of sight in [`Self::scope`]. It is read only for a question.
    pub beyond: Beyond,
}

impl Around<'_> {
    /// The question the element on this way stands in: the outer one, when there are two.
    fn question_of<'n>(&self, way: &[&'n Node]) -> Option<&'n Node> {
        if self.is_dialog { way.first().copied() } else { way.iter().find(|node| node.is_dialog).copied() }
    }

    pub fn is_question(&self, way: &[&Node]) -> bool {
        self.question_of(way).is_some()
    }

    /// The part of the window a press belongs to: the question it stands in, or its page, or all of it.
    pub fn scope<'n>(&'n self, way: &[&'n Node]) -> &'n Node {
        let page = way.iter().find(|node| node.kind == Kind::Document).copied();
        self.question_of(way).or(page).unwrap_or(self.root)
    }

    /// What the user reads before a yes: everything in the question the element stands in, also what only scrolling shows, and
    /// what is chosen and filled in behind it. Without a question it is what stands around the element, and then what the
    /// window says the step may be about: the chosen lines, the ticked boxes, the filled fields, money and addresses. A small
    /// window is told whole. Words that are left out are never left out in silence: outside of a question the user hears that
    /// there was more, and a question that is not whole is not asked.
    pub fn shown(&self, way: &[&Node], why: &Why) -> Told {
        let mut out = Told::default();
        let Some(element) = way.last() else { return out };
        if let Some(question) = self.question_of(way) {
            let mut is_object = false;
            write_all(question, element.number, &mut out, &mut is_object);
            self.beyond.nodes.iter().for_each(|node| write_all(node, 0, &mut out, &mut is_object));
            // Something in it was there and could not be read.
            out.is_cut |= out.is_unsure || !self.is_whole || !self.beyond.is_whole || self.beyond.misses_chosen;
            for line in self.behind(way) {
                is_object |= line.is_chosen;
                out.add(line);
            }
            out.is_unsure |= !is_object && !is_record(element.kind) || !self.beyond.is_behind_whole;
        } else {
            out = self.around(way, element);
            out.is_unsure |= !self.is_whole;
            // The entry it was folded out of says what it does.
            out.texts.splice(0..0, self.path(way));
            // One of them made it ask, and the others are about it just as well.
            if matches!(why, Why::Text(_)) {
                all_told(self.root, &policy::asks_final, &mut out.texts);
            }
        }
        if is_record(element.kind) {
            let own = record(element, 0);
            out.take_flags(&own);
            out.texts.extend(own.texts.into_iter().filter(|text| *text != element.name));
        } else {
            let own = texts_in(element);
            let is_new = |text: &&&str| policy::is_wordless(&element.name) || !element.name.contains(**text);
            out.texts.extend(own.iter().filter(is_new).map(|text| (*text).to_string()));
        }
        if let Why::Text(text) = why
            && !out.texts.iter().any(|told| told.contains(text.as_str()))
        {
            out.texts.push(text.clone());
        }
        let mut seen = HashSet::new();
        out.texts.retain(|text| !text.trim().is_empty() && seen.insert(text.clone()));
        out
    }

    /// The way to an element from what it was folded out of, or stands in, when that has a final name: `Delete > All messages`.
    fn path(&self, way: &[&Node]) -> Option<String> {
        let (element, holders) = way.split_last()?;
        let is_holder = |node: &&&Node| {
            let can_hold = matches!(node.kind, Kind::MenuItem | Kind::Menu | Kind::Group | Kind::List | Kind::Toolbar);
            can_hold && !node.is_dialog && !policy::is_wordless(&node.name)
        };
        let names: Vec<&str> = holders.iter().filter(is_holder).map(|node| node.name.trim()).collect();
        let first = names.iter().position(|name| is_deed_of_menu(name));
        let above = first.map(|at| names[at..].join(" > ")).or_else(|| self.beyond.opened_by.clone())?;
        let inside = texts_in(element).join(" ");
        let name = [element.name.trim(), &inside, element.kind.word()].into_iter().find(|name| !policy::is_wordless(name))?;
        Some(format!("{above} > {name}"))
    }

    /// What is chosen and filled in behind the question the element stands in: `Delete the selected files?` is about that.
    fn behind(&self, way: &[&Node]) -> Vec<Line> {
        let Some(question) = self.question_of(way) else { return Vec::new() };
        let mut part = Part::default();
        if question.number != self.root.number {
            part.add(self.root, question.number, Place::default());
        }
        self.beyond.behind.iter().for_each(|node| part.add(node, 0, Place::default()));
        part.lines.retain(|line| line.is_chosen || line.is_field);
        part.lines
    }

    /// What the window tells about a press that no question stands around.
    fn around(&self, way: &[&Node], element: &Node) -> Told {
        let mut out = Told { is_cut: self.beyond.misses_chosen, ..Told::default() };
        let row = row_of(way);
        let is_in_line = row.is_some();
        if let Some(row) = &row {
            out.take_flags(row);
        }
        let near = if is_in_line {
            // The line says it.
            Part::default()
        } else {
            let holders = way.iter().rev().skip(1).take_while(|node| !matches!(node.kind, Kind::Document | Kind::Window));
            let mut told = holders.map(|holder| Part::of(holder, element.number));
            let says = |line: &Line| !matches!(line.says, Says::Other | Says::Listed) && !policy::is_wordless(&line.text);
            told.find(|part| part.lines.iter().any(says)).unwrap_or_else(|| {
                let mut above = None;
                // Another line of a list is not what it stands under.
                let is_way = |node: &Node| !is_record(node.kind) || way.iter().any(|holder| holder.number == node.number);
                text_above(self.root, element.number, &is_way, &mut above);
                let line = above.filter(|text| !is_clock(text)).map(|text| Line { text: text.into(), ..Line::default() });
                Part { lines: line.into_iter().collect() }
            })
        };
        let mut all = Part::of(self.scope(way), element.number);
        self.beyond.nodes.iter().for_each(|node| all.add(node, element.number, Place::default()));
        let is_answered = all.answered();
        let mut has_object = is_in_line || is_record(element.kind);
        for part in [near, all] {
            let (is_small, is_all_small) = (part.is_small(false), part.is_small(true));
            for line in part.lines {
                has_object |= matches!(line.says, Says::Object | Says::Text);
                let is_told = match line.says {
                    // The other lines of a list with a chosen one are not what the step is about.
                    Says::Listed if is_in_line || is_answered(&line) => continue,
                    // Nobody says which one it is: all of them or none, and the user hears that.
                    Says::Listed => {
                        out.is_unsure = true;
                        is_all_small
                    }
                    Says::Other => !is_in_line && is_all_small,
                    Says::Nothing => !is_in_line && is_small,
                    _ => true,
                };
                if is_told {
                    out.add(line);
                } else {
                    out.is_unsure |= !is_in_line;
                }
            }
        }
        out.is_unsure |= !has_object || !self.beyond.is_whole;
        out
    }

    /// The text in the window that tells `what`. What nobody could read may tell it as well.
    fn told(&self, what: &dyn Fn(&str) -> bool) -> Option<Why> {
        fn find(node: &Node, is_in_question: bool, what: &dyn Fn(&str) -> bool) -> Option<Why> {
            if is_unread(node) {
                return Some(Why::Unread);
            }
            let is_in_question = is_in_question || node.is_dialog;
            if let Some(text) = told(node, is_in_question).find(|text| what(text)) {
                return Some(Why::Text(text.into()));
            }
            // The text in a button is the name of the button, not a question.
            let is_press = matches!(node.kind, Kind::Button | Kind::Link | Kind::MenuItem);
            let inside = node.children.iter().filter(|_| !is_press);
            inside.into_iter().find_map(|child| find(child, is_in_question, what))
        }
        if !self.is_whole {
            return Some(Why::Unread);
        }
        what(self.title).then(|| Why::Text(self.title.into())).or_else(|| find(self.root, self.is_dialog, what))
    }

    /// The first text of the question the element on this way stands in.
    fn question(&self, way: &[&Node]) -> Why {
        fn first(node: &Node) -> Option<&str> {
            let is_press = matches!(node.kind, Kind::Button | Kind::Link | Kind::MenuItem);
            let own = told(node, false).find(|text| !policy::is_wordless(text));
            own.or_else(|| node.children.iter().filter(|_| !is_press).find_map(first))
        }
        let inner = way.iter().rev().find(|node| node.is_dialog).copied().unwrap_or(self.root);
        let texts = [first(inner), Some(self.title).filter(|title| !title.is_empty())];
        texts.into_iter().flatten().next().map_or(Why::Unknown, |text| Why::Text(text.into()))
    }
}

/// What stands in the question for the user.
#[derive(Debug, Default)]
pub struct Told {
    pub texts: Vec<String>,
    /// A part of it cannot be told.
    pub is_cut: bool,
    /// The window may be about more than this, or does not say what the step is about.
    pub is_unsure: bool,
    /// A code may stand in it.
    pub may_be_secret: bool,
}

impl Told {
    fn take_flags(&mut self, of: &Told) {
        self.is_cut |= of.is_cut;
        self.is_unsure |= of.is_unsure;
        self.may_be_secret |= of.may_be_secret;
    }

    fn add(&mut self, line: Line) {
        self.is_cut |= line.is_cut;
        self.is_unsure |= line.is_unsure;
        self.may_be_secret |= line.may_be_secret;
        if line.says == Says::Text && line.text.chars().count() > MAX_BODY {
            self.is_unsure = true;
            self.texts.push(line.text.chars().take(MAX_BODY).chain("...".chars()).collect());
        } else {
            self.texts.push(line.text);
        }
    }
}

/// What belongs to a part of a window but is out of sight.
pub struct Beyond {
    pub nodes: Vec<Node>,
    /// Nothing more is known to be there.
    pub is_whole: bool,
    /// A chosen line may be among what was not read.
    pub misses_chosen: bool,
    /// The same with the number of the element each one stands in, until [`Self::put_under`] puts them there.
    pub under: Vec<(u32, Node)>,
    /// The windows behind a question that is a window itself.
    pub behind: Vec<Node>,
    /// They were read, with what is chosen in them out of sight.
    pub is_behind_whole: bool,
    /// The entry with a final name the element came with when it was folded out: a menu may be a window that does not say so.
    pub opened_by: Option<String>,
}

impl Default for Beyond {
    fn default() -> Self {
        Self {
            nodes: Vec::new(),
            is_whole: true,
            misses_chosen: false,
            under: Vec::new(),
            behind: Vec::new(),
            is_behind_whole: true,
            opened_by: None,
        }
    }
}

impl Beyond {
    /// The window with what is out of sight in its places. What has none there stays apart.
    pub fn put_under(&mut self, root: &Node) -> Node {
        fn put(node: &mut Node, all: &mut HashMap<u32, Vec<Node>>) {
            node.children.iter_mut().for_each(|child| put(child, all));
            node.children.extend(all.remove(&node.number).unwrap_or_default());
        }
        let mut root = root.clone();
        let mut all: HashMap<u32, Vec<Node>> = HashMap::new();
        for (number, node) in std::mem::take(&mut self.under) {
            all.entry(number).or_default().push(node);
        }
        put(&mut root, &mut all);
        let rest = !all.is_empty();
        self.nodes.extend(all.into_values().flatten());
        self.is_whole &= !rest;
        root
    }
}

/// A window that is told whole: that much a user reads.
const MAX_SMALL: usize = 1500;
const MAX_SMALL_LINES: usize = 25;
/// The beginning of a long text that is written in the window.
const MAX_BODY: usize = 300;

/// What a line of a window is for the step.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
enum Says {
    #[default]
    Nothing,
    /// A ticked box, a choice: how it is done.
    Way,
    /// A chosen line, a filled field, money, an address: what it is done with.
    Object,
    /// A line of a list that is not chosen.
    Listed,
    /// A long text somebody wrote.
    Text,
    /// Something to press that is no known command: a receiver, an article.
    Other,
}

#[derive(Debug, Default)]
struct Line {
    text: String,
    says: Says,
    is_cut: bool,
    is_unsure: bool,
    may_be_secret: bool,
    is_chosen: bool,
    is_field: bool,
    /// The list it stands in; None when nobody knows, or in none.
    list: Option<u32>,
}

/// Where a node stands in its part of the window.
#[derive(Clone, Copy, Default)]
struct Place {
    /// Inside of a line of a list.
    is_in_line: bool,
    /// Inside of a line that is told whole.
    is_told: bool,
    list: Option<u32>,
}

/// What a part of a window tells beside the element.
#[derive(Default)]
struct Part {
    lines: Vec<Line>,
}

impl Part {
    fn of(node: &Node, element: u32) -> Self {
        let mut out = Self::default();
        out.add(node, element, Place::default());
        out
    }

    /// Whether a user reads all of it, `with_rest` also the lines nobody chose and what can be pressed.
    fn is_small(&self, with_rest: bool) -> bool {
        let lines = self.lines.iter().filter(|line| with_rest || !matches!(line.says, Says::Listed | Says::Other));
        let (count, length) = lines.fold((0, 0), |(count, length), line| (count + 1, length + line.text.chars().count()));
        count <= MAX_SMALL_LINES && length <= MAX_SMALL
    }

    /// Whether the list of a line has a chosen one. What stands in no list, or in one nobody knows, answers for no other line.
    fn answered(&self) -> impl Fn(&Line) -> bool + use<> {
        let chosen: HashSet<u32> = self.lines.iter().filter(|line| line.is_chosen).filter_map(|line| line.list).collect();
        move |line| line.list.is_some_and(|list| chosen.contains(&list))
    }

    fn write(&mut self, node: &Node, says: Says) {
        let mut told = Told::default();
        write_line(node, &mut told);
        let is_field = says == Says::Object && matches!(node.kind, Kind::Field);
        // Without a word to tell there may still be one that nobody could read.
        if told.texts.is_empty() && (told.is_cut || told.is_unsure) {
            told.texts.push(String::new());
        }
        self.lines.extend(told.texts.iter().map(|text| Line {
            text: text.clone(),
            says,
            is_cut: told.is_cut,
            is_unsure: told.is_unsure,
            may_be_secret: told.may_be_secret,
            is_field,
            ..Line::default()
        }));
    }

    fn add(&mut self, node: &Node, element: u32, at: Place) {
        use Kind::*;
        if node.number == element && element != 0 || matches!(node.kind, Scenery | Progress | TitleBar) {
            return;
        }
        if matches!(node.kind, Button | Link | MenuItem | Tab) {
            // In a line it is a part of the line.
            let text = press_text(node).filter(|_| !at.is_in_line);
            self.lines.extend(text.map(|text| Line { text, says: Says::Other, ..Line::default() }));
            return;
        }
        // The entries of a menu are what else can be done, and never what it is done with.
        if node.kind == Menu {
            return;
        }
        let is_filled = is_filled(node);
        if is_record(node.kind) {
            let is_chosen = node.is_selected || has_tick(node);
            // A cell is a part of its line.
            if !(at.is_in_line && node.kind != TreeItem && !is_chosen) {
                let told = record(node, element);
                let text = told.texts.join(", ");
                let is_wordless = policy::is_wordless(&text);
                let says = match node.kind {
                    _ if !is_chosen => Says::Listed,
                    TreeItem => Says::Way,
                    _ => Says::Object,
                };
                if !is_wordless || is_chosen {
                    self.lines.push(Line {
                        text: if is_wordless { String::new() } else { format!("{}{text}", if is_chosen { "> " } else { "" }) },
                        says,
                        is_cut: told.is_cut,
                        // Something is chosen, and nobody can say which one it is.
                        is_unsure: told.is_unsure || is_wordless,
                        may_be_secret: told.may_be_secret,
                        is_chosen: is_chosen && !is_wordless,
                        is_field: false,
                        list: at.list,
                    });
                }
            }
            // The lines below a branch are lines of their own.
            let is_told = (is_chosen || at.is_told) && node.kind != TreeItem;
            let at = Place { is_in_line: true, is_told, ..at };
            node.children.iter().for_each(|child| self.add(child, element, at));
            return;
        }
        let mut at = at;
        if matches!(node.kind, List | Table | Tree) {
            at = Place { is_in_line: false, is_told: false, list: Some(node.number) };
        }
        match node.kind {
            _ if at.is_told => {}
            // The name of a page is the title, and its address is no text.
            Document if !node.is_box && !node.children.is_empty() => {}
            Document => self.write(node, Says::Text),
            Field | Slider if node.is_secret() || is_filled => {
                let is_search = only_looks(&node.name);
                self.write(node, if is_search || node.kind == Slider { Says::Way } else { Says::Object });
            }
            Choice => {
                self.write(node, Says::Way);
                // What is chosen in it is its value.
                if is_filled {
                    return;
                }
            }
            // In a line it is the tick of the line.
            CheckBox | Radio if at.is_in_line && policy::is_wordless(&node.name) => {}
            CheckBox | Radio if node.is_on == Some(true) || node.is_selected => self.write(node, Says::Way),
            // It goes on, so nobody agrees to it, and it is not told as if it stood still.
            Text if !at.is_in_line && is_clock(&node.name) => {
                self.lines.push(Line { is_unsure: true, ..Line::default() });
            }
            _ if !at.is_in_line => {
                let is_object = is_object(node);
                self.write(node, if is_object { Says::Object } else { Says::Nothing });
            }
            _ => {}
        }
        node.children.iter().for_each(|child| self.add(child, element, at));
    }
}

fn is_filled(node: &Node) -> bool {
    node.value.as_ref().is_some_and(|value| !value.trim().is_empty())
}

/// Whether a node names money, an account or an address.
fn is_object(node: &Node) -> bool {
    [Some(&node.name), node.value.as_ref(), node.visible.as_ref()].into_iter().flatten().any(|text| policy::is_object(text))
}

fn is_record(kind: Kind) -> bool {
    matches!(kind, Kind::Item | Kind::Row | Kind::TreeItem)
}

/// Whether the box of a line is ticked, also in a cell of it. A line below it has its own.
fn has_tick(node: &Node) -> bool {
    let is_other = |child: &Node| {
        matches!(child.kind, Kind::List | Kind::Table | Kind::Tree) || is_record(child.kind) && node.kind == Kind::TreeItem
    };
    let is_on = |node: &Node| node.kind == Kind::CheckBox && node.is_on == Some(true);
    node.is_on == Some(true) || node.children.iter().any(|child| !is_other(child) && (is_on(child) || has_tick(child)))
}

/// What can be pressed, as the user reads it; None for a command everybody knows and for one without a word.
fn press_text(node: &Node) -> Option<String> {
    let is_command = |text: &str| {
        let is_word = policy::words(text).len() == 1 && (policy::is_final(text) || policy::is_ending(text));
        is_word || is_known(text) || policy::is_refusal(text) || policy::is_step(text) || policy::is_cancel(text)
    };
    let inside = texts_in(node).join(" ");
    let inside = Some(inside.as_str()).filter(|text| !policy::is_wordless(text) && !node.name.contains(*text));
    let name = Some(node.name.trim()).filter(|name| !policy::is_wordless(name));
    let texts: Vec<&str> = name.into_iter().chain(inside).collect();
    if texts.iter().all(|text| is_command(text)) {
        return None;
    }
    let text = texts.join(": ");
    Some(if node.kind == Kind::Link { text } else { format!("[{text}]") })
}

/// A line of a list as the user reads it: its name and its value, and everything in it that is no line of its own.
fn record(line: &Node, element: u32) -> Told {
    fn cells(node: &Node, is_branch: bool, element: u32, out: &mut Told) {
        use Kind::*;
        for child in &node.children {
            let is_element = child.number == element && element != 0;
            if is_element || matches!(child.kind, Scenery | Progress | TitleBar | Menu) || is_branch && is_record(child.kind) {
                continue;
            }
            match child.kind {
                // Lists in a line are too much for a line.
                List | Table | Tree => {
                    let mut inner = Told::default();
                    write_all(child, element, &mut inner, &mut false);
                    out.is_unsure |= !inner.texts.is_empty();
                    continue;
                }
                Button | Link | MenuItem | Tab => {
                    out.texts.extend(press_text(child));
                    continue;
                }
                CheckBox | Radio if policy::is_wordless(&child.name) => {}
                Document if !child.is_box && !child.children.is_empty() => {}
                _ => write_as(child, false, out),
            }
            cells(child, is_branch, element, out);
        }
    }
    let mut out = Told::default();
    write_as(line, false, &mut out);
    let own = out.texts.len();
    cells(line, line.kind == Kind::TreeItem, element, &mut out);
    let bare = |text: &str| policy::words(text).concat();
    let inside = bare(&out.texts[own..].join(" "));
    // Many programs give a line the texts of its cells as the name.
    if out.texts.first().filter(|_| own > 0).is_some_and(|name| bare(name) == inside) {
        out.texts.truncate(own);
    }
    let mut seen: Vec<String> = Vec::new();
    for text in std::mem::take(&mut out.texts) {
        let is_said = |known: &String| known == &text || known.split([';', '\t', '\n']).any(|part| part.trim() == text);
        if !seen.iter().any(is_said) {
            seen.push(text);
        }
    }
    out.texts = seen;
    out
}

/// A line of a question as the user reads it: a box with its tick, a field with what is in it, a button in brackets.
fn write_line(node: &Node, out: &mut Told) {
    write_as(node, node.is_selected, out);
}

fn write_as(node: &Node, is_selected: bool, out: &mut Told) {
    use Kind::*;
    let name = node.name.trim();
    let value = match &node.value {
        _ if node.is_secret() => Some("***"),
        Some(value) => Some(value.as_str()),
        None => node.visible.as_deref(),
    };
    let mark = if is_selected && is_record(node.kind) { "> " } else { "" };
    // What a field is called stands beside it, also when the value has the same letters in it. A line often begins with its name.
    let is_field = matches!(node.kind, Field | Choice | Document);
    let has_name = |value: &str| {
        let rest = value.trim().strip_prefix(name);
        rest.is_some_and(|rest| rest.is_empty() || !is_field && !rest.starts_with(char::is_alphanumeric))
    };
    let line = match (node.kind, value.filter(|value| !value.trim().is_empty())) {
        (CheckBox | Radio, _) => format!("[{}] {name}", if node.is_on == Some(true) || is_selected { "x" } else { " " }),
        (Button | MenuItem | Tab, _) if !name.is_empty() => format!("[{name}]"),
        (_, Some(value)) if name.is_empty() || has_name(value) => format!("{mark}{value}"),
        (_, Some(value)) => format!("{mark}{name}: {value}"),
        (_, None) if is_selected => format!("> {name}"),
        (_, None) => name.into(),
    };
    // The dots of a field for passwords are all the user sees too. A field that is hidden for its name stands there open, and
    // nobody agrees to what is kept from him.
    out.is_cut |= node.is_secret() && !node.is_password;
    out.is_unsure |= node.misses_value || is_unread(node);
    let is_code = node.is_code || node.is_secret() || node.may_be_code();
    out.may_be_secret |= value.is_some_and(|value| !value.trim().is_empty()) && is_code;
    if !policy::is_wordless(&line) {
        out.texts.push(line);
    }
}

/// Everything that stands in a question but the element itself, and whether it names what the step is about.
fn write_all(node: &Node, element: u32, out: &mut Told, has_object: &mut bool) {
    if matches!(node.kind, Kind::Scenery | Kind::Progress | Kind::TitleBar) || node.number == element && element != 0 {
        return;
    }
    let before = out.texts.len();
    write_line(node, out);
    let is_filled = matches!(node.kind, Kind::Field) && is_filled(node) && !only_looks(&node.name);
    *has_object |= out.texts.len() > before && (is_record(node.kind) || is_filled || is_object(node));
    node.children.iter().for_each(|child| write_all(child, element, out, has_object));
}

/// Every text of a window that tells `what`.
fn all_told(node: &Node, what: &dyn Fn(&str) -> bool, out: &mut Vec<String>) {
    out.extend(told(node, false).filter(|text| what(text)).map(String::from));
    let is_press = matches!(node.kind, Kind::Button | Kind::Link | Kind::MenuItem);
    node.children.iter().filter(|_| !is_press).for_each(|child| all_told(child, what, out));
}

/// Whether a press may run a file, and which text says so: a name like `setup.exe` in the element or beside it, or a download
/// that is opened. What only shows, copies or finds something runs nothing.
fn runs_a_file(around: &Around, way: &[&Node], said: &str, parts: &[&Node]) -> Option<Why> {
    fn any<'a>(node: &'a Node, own: u32, is: &dyn Fn(&str) -> bool) -> Option<&'a str> {
        if node.number == own {
            return None;
        }
        let is_name = is(&node.name).then_some(node.name.as_str());
        is_name.or_else(|| node.children.iter().find_map(|child| any(child, own, is)))
    }
    let (element, holders) = way.split_last()?;
    if policy::opens_always(said) {
        return Some(Why::Name);
    }
    if only_looks(said) {
        return None;
    }
    let text = |text: &str| Some(Why::Text(text.into()));
    if policy::names_runnable(&element.name) {
        return Some(Why::Name);
    }
    if policy::names_runnable(&element.help) {
        return Some(Why::Hint(element.help.clone()));
    }
    if let Some(part) = parts.iter().find(|part| policy::names_runnable(&part.name)) {
        return text(&part.name);
    }
    let opens = policy::opens(said);
    let mut near = holders.iter().rev().take_while(|node| !matches!(node.kind, Kind::Document | Kind::Window));
    let is_file = |told: &str| policy::names_runnable(told) || opens && policy::names_download(told);
    // A line among others, and a button known to open nothing (`Save`), are about themselves.
    if opens || !is_line(element.kind) && !is_known(said) {
        let line = near.clone().find(|node| matches!(node.kind, Kind::Item | Kind::Row | Kind::TreeItem));
        let found = line.and_then(|line| any(line, element.number, &is_file)).or_else(|| {
            near.find_map(|holder| {
                let mut told = Vec::new();
                all_nodes(holder, element.number, &mut told);
                (!told.is_empty()).then(|| told.into_iter().find(|text| is_file(text)))
            })?
        });
        if let Some(found) = found {
            return text(found);
        }
    }
    if !opens {
        return None;
    }
    // What `Open` opens is chosen elsewhere in the window.
    if let Some(file) = any(around.root, element.number, &policy::names_runnable) {
        return text(file);
    }
    let mut above = None;
    text_above(around.root, element.number, &|_| true, &mut above);
    [Some(around.title), above].into_iter().flatten().find(|text| is_file(text)).and_then(text)
}

/// The texts of a part of a window that are no press, without the element.
fn all_nodes<'a>(node: &'a Node, element: u32, out: &mut Vec<&'a str>) {
    if node.number == element || matches!(node.kind, Kind::Button | Kind::Link | Kind::MenuItem) {
        return;
    }
    out.extend(told(node, false).filter(|text| !policy::is_wordless(text)));
    node.children.iter().for_each(|child| all_nodes(child, element, out));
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
/// under it does that too. A question also lists what it will do in lines and in fields.
fn told(node: &Node, is_in_question: bool) -> impl Iterator<Item = &str> {
    let has_name = match node.kind {
        Kind::Button | Kind::Link | Kind::Menu | Kind::MenuItem | Kind::Tab | Kind::Scenery | Kind::TitleBar => false,
        Kind::Item | Kind::Row | Kind::TreeItem => node.is_selected || is_in_question,
        _ => true,
    };
    let has_value = matches!(node.kind, Kind::Document | Kind::Choice) || is_in_question && node.kind == Kind::Field;
    let value = node.value.as_deref().filter(|_| has_value);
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
    let mut parts = Vec::new();
    parts_of(node, false, &mut parts);
    texts_of(&parts)
}

fn texts_of<'a>(parts: &[&'a Node]) -> Vec<&'a str> {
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

/// Whether an entry with this name does something final, or holds what does. The bin only shows what is in it.
pub fn is_deed_of_menu(name: &str) -> bool {
    (policy::is_final(name) || policy::is_ending(name)) && !policy::is_trash(name) && !policy::is_menu_title(name)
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

/// Lines a program may turn into a button: outside of the classic controls, to choose one is a click.
fn is_line(kind: Kind) -> bool {
    matches!(kind, Kind::Item | Kind::Row | Kind::TreeItem | Kind::MenuItem)
}

/// What the names, the hints and the ids in an element say about a press on it.
fn says_final(element: &Node, inside: &[&str], parts: &[&Node], is: &dyn Fn(&str) -> bool) -> Option<Why> {
    if is(&element.name) {
        return Some(Why::Name);
    }
    // Drawn letter by letter, a word is one all the same.
    let text = |text: &str| Some(Why::Text(text.into()));
    for whole in [inside.join(" "), inside.concat()] {
        if is(&whole) {
            return text(&whole);
        }
    }
    parts.iter().find_map(|part| {
        if is(&part.name) {
            text(&part.name)
        } else if policy::asks_final(&part.help) {
            Some(Why::Hint(part.help.clone()))
        } else {
            policy::is_final_id(&part.id).then(|| Why::Id(part.id.clone()))
        }
    })
}

/// What a bare `Cancel` ends where no question is drawn: the booking it stands beside. None where it leaves a form or the
/// question before it, or stops something that runs.
fn ended_by_cancel(way: &[&Node]) -> Option<Why> {
    #[derive(Default)]
    struct Beside<'a> {
        text: Option<&'a str>,
        /// Something it may leave: a field, the button that goes on, a bar, a question before it.
        is_form: bool,
        is_behind: bool,
    }
    fn look<'a>(node: &'a Node, number: u32, out: &mut Beside<'a>) {
        use Kind::*;
        if node.number == number {
            out.is_behind = true;
            return;
        }
        out.is_form |= match node.kind {
            Field | Choice | Slider | CheckBox | Radio | Progress => true,
            Button | Link => {
                let mut names = vec![node.name.as_str()];
                names.extend(texts_in(node));
                names.iter().any(|name| policy::is_agreement(name) || policy::is_saving(name))
            }
            _ => node.is_box,
        };
        let is_press = matches!(node.kind, Button | Link | MenuItem | Tab | TitleBar | Scenery);
        for text in told(node, true).filter(|text| !is_press && !policy::is_wordless(text)) {
            out.is_form |= !out.is_behind && text.contains(['?', '\u{ff1f}']);
            if !out.is_behind || out.text.is_none() {
                out.text = Some(text);
            }
        }
        if !is_press {
            node.children.iter().for_each(|child| look(child, number, out));
        }
    }
    let (element, holders) = way.split_last()?;
    for holder in holders.iter().rev() {
        let mut beside = Beside::default();
        holder.children.iter().for_each(|child| look(child, element.number, &mut beside));
        if beside.is_form {
            return None;
        }
        if let Some(text) = beside.text {
            return Some(Why::Text(text.into()));
        }
        // Around a page are the bars of the browser.
        if holder.kind == Kind::Document {
            return None;
        }
    }
    None
}

/// Whether a press sends, pays or deletes something, or may do so, and the user is asked: why. None when it goes.
pub fn asks_first(around: &Around, number: u32, press: Press) -> Option<Why> {
    let mut way = Vec::new();
    way_to(around.root, number, &mut way);
    let Some(element) = way.last().copied() else { return Some(Why::Unread) };
    if policy::asks_final(&element.help) {
        return Some(Why::Hint(element.help.clone()));
    }
    if policy::is_final_id(&element.id) {
        return Some(Why::Id(element.id.clone()));
    }
    let (name, kind) = (element.name.as_str(), element.kind);
    let is_in_question = around.is_dialog || way.iter().any(|node| node.is_dialog);
    let final_text = || around.told(&policy::asks_final);
    let is_click = is_line(kind)
        && press != Press::Toggle
        && (!element.is_classic || is_in_question && final_text().is_some_and(|why| why != Why::Unread));
    // Only a real press may press what stands in the element.
    let mut parts = Vec::new();
    parts_of(element, press != Press::Invoke, &mut parts);
    let inside = texts_of(&parts);
    let together = inside.join(" ");
    // A sign, or no name at all: the text in it says what it does, or its hint.
    let said = match (policy::is_wordless(name), policy::is_wordless(&together)) {
        (false, _) => name,
        (true, false) => together.as_str(),
        (true, true) => &element.help,
    };
    let is_yes_to_it = || final_text().filter(|_| policy::is_agreement(said));
    let is_under_deed = || (!is_in_question && around.path(&way).is_some()).then_some(Why::Name);
    if !starts_something(kind, press) && !is_click {
        let is_entry = kind == Kind::MenuItem;
        return quiet_press(element, press, said, &parts).or_else(is_yes_to_it).or_else(|| is_under_deed().filter(|_| is_entry));
    }
    // To open the bin in a tree of folders shows what is in it.
    let is_bin = kind == Kind::TreeItem && press != Press::Invoke && policy::is_trash(name);
    let is_fold = matches!(press, Press::Expand | Press::Collapse);
    let is_title = |text: &str| kind == Kind::MenuItem && is_fold && policy::is_menu_title(text);
    let is_final = |text: &str| (policy::is_final(text) || policy::is_ending(text)) && !is_title(text);
    if !is_bin && let Some(why) = says_final(element, &inside, &parts, &is_final) {
        return Some(why);
    }
    // One page on in a browser, and somebody's mail to somebody else.
    if policy::is_forward(said) && around.told(&policy::is_about_message).is_some() {
        return Some(Why::Name);
    }
    if kind == Kind::Link && policy::is_amount(said) {
        return Some(Why::Name);
    }
    // Fields, tabs and the heads of columns answer nothing, not in a question either.
    if matches!(kind, Kind::Tab | Kind::Choice | Kind::Field | Kind::CheckBox | Kind::Radio | Kind::Slider | Kind::Header) {
        return is_yes_to_it();
    }
    // A question may stand in the part nobody could read.
    if !around.is_whole {
        return Some(Why::Unread);
    }
    if !policy::is_telling(said) {
        return Some(Why::Unknown);
    }
    if policy::is_refusal(said) {
        let keeps = || around.told(&policy::asks_to_keep).filter(|_| policy::is_no(said));
        let leaves = || around.told(&|text| policy::loses_by_leaving(text, said)).filter(|_| is_in_question);
        let ends = || ended_by_cancel(&way).filter(|_| !is_in_question && policy::is_cancel(said));
        return keeps().or_else(|| around.told(&|text| policy::asks_about(text, said))).or_else(leaves).or_else(ends);
    }
    if let Some(why) = runs_a_file(around, &way, said, &parts) {
        return Some(why);
    }
    // A link, an entry of a menu and a line of a list may be about anything: only a final name asks, and a yes.
    if !is_in_question && (kind == Kind::Link || is_line(kind)) {
        // `here` does what the sentence before it says.
        let points = || {
            let mut above = None;
            text_above(around.root, number, &|_| true, &mut above);
            let told = above.filter(|text| policy::asks_final(text)).map(|text| Why::Text(text.into()));
            policy::is_pointing(said).then(|| told.unwrap_or(Why::Unknown))
        };
        // To fold something out only shows what is in it.
        let is_fold = matches!(press, Press::Expand | Press::Collapse);
        let under = || is_under_deed().filter(|_| !is_fold);
        let is_yes = || policy::is_bare_yes(said).then_some(Why::Unknown);
        return is_yes_to_it().or_else(points).or_else(under).or_else(is_yes);
    }
    if policy::is_step(said) {
        let id = way.iter().find(|node| policy::is_final_id(&node.id)).map(|node| Why::Id(node.id.clone()));
        return id.or_else(final_text);
    }
    // In a question everything answers it that does not take it back.
    if is_in_question {
        return Some(final_text().unwrap_or_else(|| around.question(&way)));
    }
    // Many programs, web pages above all, draw a question without saying that it is one.
    if let Some(why) = around.told(&policy::is_final_question) {
        return Some(why);
    }
    // What will be sent or deleted may also be said without a question: the text right above the button counts.
    let mut above = None;
    text_above(around.root, number, &|_| true, &mut above);
    if let Some(text) = above.filter(|text| policy::asks_final(text)) {
        return Some(Why::Text(text.into()));
    }
    // The one of the browser stands beside the page, not in it.
    if way.iter().any(|node| node.kind == Kind::Document)
        && let Some(why) = around.told(&|text| policy::is_reload_of_money(said, text))
    {
        return Some(why);
    }
    // Everything else is a command, so an `OK` asks here as well. A text in it that its name does not tell counts like the name.
    if policy::asks_final(said) {
        return Some(Why::Name);
    }
    let is_harmless = |text: &str| is_known(text) || only_looks(text) && is_calm(around, &way);
    if !is_harmless(said) {
        return Some(Why::Unknown);
    }
    let strange = inside.iter().find(|text| !policy::is_wordless(text) && !said.contains(**text) && !is_harmless(text));
    strange.map(|text| Why::Text((*text).into()))
}

/// The last text before an element, in the order of reading; true when the element was found.
fn text_above<'a>(node: &'a Node, number: u32, has: &dyn Fn(&Node) -> bool, last: &mut Option<&'a str>) -> bool {
    if node.number == number {
        return true;
    }
    if !has(node) {
        return false;
    }
    if let Some(text) = told(node, false).filter(|text| !policy::is_wordless(text)).last() {
        *last = Some(text);
    }
    let is_press = matches!(node.kind, Kind::Button | Kind::Link | Kind::MenuItem);
    !is_press && node.children.iter().any(|child| text_above(child, number, has, last))
}

/// Whether nothing final stands in the window, nor in the line the element is in.
fn is_calm(around: &Around, way: &[&Node]) -> bool {
    let is_final_line = |node: &&Node| {
        let mut parts = Vec::new();
        parts_of(node, false, &mut parts);
        policy::asks_final(&node.name) || parts.iter().any(|part| told(part, true).any(policy::asks_final))
    };
    let lines = way.iter().rev().skip(1).filter(|node| matches!(node.kind, Kind::Item | Kind::Row | Kind::TreeItem));
    around.told(&policy::asks_final).is_none() && !lines.into_iter().any(is_final_line)
}

/// To choose a line, to tick a box or to fold something out.
fn quiet_press(element: &Node, press: Press, said: &str, parts: &[&Node]) -> Option<Why> {
    let kind = element.kind;
    let is_choice = matches!(kind, Kind::Item | Kind::Row | Kind::TreeItem) && press == Press::Select && element.is_classic;
    let is_shown = is_choice || matches!(kind, Kind::TreeItem | Kind::Tab);
    if is_shown && policy::is_trash(said) {
        return None;
    }
    // A box and a switch do it at once, and in many programs a choice does too.
    let is_at_once = press == Press::Toggle || matches!(kind, Kind::MenuItem | Kind::Radio);
    // To choose a mail named "Send me the invoice when you are back" sends nothing.
    let is_final = |text: &str| {
        let is_deed = is_at_once && policy::is_ending(text);
        (policy::is_final(text) || is_deed) && !(is_choice && text.split_whitespace().count() > 6)
    };
    // What is folded out holds much more than its own name.
    if !matches!(kind, Kind::Group | Kind::Choice)
        && let Some(why) = says_final(element, &texts_of(parts), parts, &is_final)
    {
        return Some(why);
    }
    if is_final(&element.name) || is_final(said) {
        return Some(Why::Name);
    }
    // A box with a sign, or with letters that only look right.
    let is_box = press == Press::Toggle || kind == Kind::Radio;
    (is_box && !policy::is_telling(said)).then_some(Why::Unknown)
}

/// Whether to write `typed` into an element asks the user. A slider that is moved to its end and a choice that gets a value
/// can be the press itself (`Slide to pay`).
pub fn asks_to_write(around: &Around, number: u32, typed: &str) -> Option<Why> {
    let mut way = Vec::new();
    way_to(around.root, number, &mut way);
    let Some(element) = way.last().copied() else { return Some(Why::Unread) };
    if policy::asks_final(&element.help) {
        return Some(Why::Hint(element.help.clone()));
    }
    if policy::is_final_id(&element.id) {
        return Some(Why::Id(element.id.clone()));
    }
    // A text in a field waits there for the button beside it.
    if matches!(element.kind, Kind::Field | Kind::Document) {
        return None;
    }
    if policy::asks_final(&element.name) || policy::is_ending(&element.name) {
        return Some(Why::Name);
    }
    if !around.is_whole {
        return Some(Why::Unread);
    }
    let is_in_question = around.is_dialog || way.iter().any(|node| node.is_dialog);
    if element.kind == Kind::Choice {
        if policy::asks_final(typed) || policy::is_ending(typed) || !typed.trim().is_empty() && !policy::is_telling(typed) {
            return Some(Why::Typed);
        }
        return around.told(&policy::asks_final).filter(|_| is_in_question).or_else(|| around.told(&policy::is_final_question));
    }
    if !policy::is_telling(&element.name) {
        return Some(Why::Unknown);
    }
    around.told(&policy::asks_final)
}

/// Whether a press shows or copies a password, a key or a code: by its name, its hint, its id, or by what stands in it.
pub fn is_reveal(element: &Node) -> bool {
    let of = |node: &Node| policy::is_reveal(&node.name) || policy::is_reveal(&node.help) || policy::is_reveal_id(&node.id);
    let mut parts = Vec::new();
    parts_of(element, true, &mut parts);
    of(element) || policy::is_reveal(&texts_in(element).join(" ")) || parts.into_iter().any(of)
}

/// The line of a list an element stands in; None when it has no word beside the element. A cell may call itself a line too, so
/// it is the outer one in the list. In a tree the lines stand in each other, and there it is the inner one.
pub fn row_of(way: &[&Node]) -> Option<Told> {
    let (element, holders) = way.split_last()?;
    let is_end = |kind: Kind| matches!(kind, Kind::List | Kind::Table | Kind::Tree | Kind::Document | Kind::Window);
    let mut lines = holders.iter().rev().take_while(|node| !is_end(node.kind)).filter(|node| is_record(node.kind));
    let inner = lines.next()?;
    let outer = match inner.kind {
        Kind::TreeItem => inner,
        _ => lines.take_while(|node| node.kind != Kind::TreeItem).last().unwrap_or(inner),
    };
    let told = record(outer, element.number);
    (!policy::is_wordless(&told.texts.join(" "))).then_some(told)
}

/// A clock or the time of a film: it goes on while the user thinks, and nothing is about it where it stands by itself.
fn is_clock(text: &str) -> bool {
    let is_part = |c: char| c.is_ascii_digit() || matches!(c, ':' | ' ' | '/');
    text.contains(':') && text.chars().count() <= 20 && text.chars().all(is_part)
}

/// What an act is about, as one number: the element, the title of the window, and everything that stands in the question it
/// is in, or in the window. A yes of the user counts only for the same one: `OK` is the name of the button under every
/// question, and a line of a list may be about another record a moment later. Of a time only a plain text outside of a question
/// and of a list may change, and that one is not told ([`Part::add`]): a time in a field is what the step is about.
pub fn digest(around: &Around, number: u32, act: &str) -> String {
    fn add(hash: &mut Sha256, text: &str) {
        hash.update((text.len() as u64).to_le_bytes());
        hash.update(text.as_bytes());
    }
    fn all(hash: &mut Sha256, node: &Node, may_go_on: bool) {
        if matches!(node.kind, Kind::Scenery | Kind::Progress) {
            return;
        }
        let may_go_on = may_go_on && !is_record(node.kind) && !node.is_dialog;
        hash.update([node.kind as u8, u8::from(node.is_selected), node.is_on.map_or(2, u8::from), node.children.len() as u8]);
        let name = if may_go_on && node.kind == Kind::Text && is_clock(&node.name) { ":" } else { &node.name };
        add(hash, name);
        for text in [&node.id, &node.help].into_iter().chain(&node.value).chain(&node.visible) {
            add(hash, text);
        }
        node.children.iter().for_each(|child| all(hash, child, may_go_on));
    }
    let mut way = Vec::new();
    way_to(around.root, number, &mut way);
    let mut hash = Sha256::new();
    add(&mut hash, act);
    add(&mut hash, around.title);
    hash.update(number.to_le_bytes());
    if let Some(element) = way.last() {
        all(&mut hash, element, false);
    }
    let question = around.question_of(&way);
    all(&mut hash, question.unwrap_or(around.root), question.is_none());
    around.beyond.nodes.iter().for_each(|node| all(&mut hash, node, question.is_none()));
    // Behind a question only what the user reads of it.
    around.behind(&way).iter().for_each(|line| add(&mut hash, &line.text));
    let beyond = &around.beyond;
    add(&mut hash, beyond.opened_by.as_deref().unwrap_or_default());
    hash.update([around.is_whole, beyond.is_whole, beyond.misses_chosen, beyond.is_behind_whole].map(u8::from));
    hash.finalize().iter().map(|byte| format!("{byte:02x}")).collect()
}

#[cfg(test)]
#[path = "final_press_cases.rs"]
mod cases;

#[cfg(test)]
mod tests {
    use super::*;

    /// With `help` as the hint of the element.
    fn asks_first(around: &Around, number: u32, help: &str, press: Press) -> bool {
        fn give(node: &mut Node, number: u32, help: &str) {
            if node.number == number {
                node.help = help.into();
            }
            node.children.iter_mut().for_each(|child| give(child, number, help));
        }
        let mut root = around.root.clone();
        if !help.is_empty() {
            give(&mut root, number, help);
        }
        super::asks_first(&Around { root: &root, beyond: Beyond::default(), ..*around }, number, press).is_some()
    }

    fn classic(node: Node) -> Node {
        Node { is_classic: true, ..node }
    }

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
        asks_first(&Around { root, title: "Strona", is_dialog: false, is_whole: true, beyond: Beyond::default() }, 9, "", press)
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
        let choose = |node: Node| asks_with(&page(vec![classic(node)]), Press::Select);
        let mut row = node(9, Kind::Row, "Send me the invoice when you are back, please", vec![]);
        assert!(!choose(row.clone()));
        assert!(choose(node(9, Kind::Item, "Delete", vec![])));
        assert!(!choose(node(9, Kind::TreeItem, "Kosz", vec![])) && choose(node(9, Kind::Item, "Przenieś do kosza", vec![])));
        row.id = "deleteAll".into();
        assert!(choose(row.clone()));
        row.id.clear();
        let root = page(vec![classic(row.clone())]);
        let around = Around { root: &root, title: "", is_dialog: false, is_whole: true, beyond: Beyond::default() };
        assert!(asks_first(&around, 9, "Deletes the mail", Press::Select));
        // Anywhere but in the classic lists to choose a line is a click, so a long name softens nothing.
        assert!(asks_with(&page(vec![row]), Press::Select));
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
        let around = |title| Around { root: &root, title, is_dialog: false, is_whole: true, beyond: Beyond::default() };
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
        // Under such a question nothing but a refusal goes, whatever it is called.
        for name in ["Search", "Next page", "Restore", "Save"] {
            assert!(asks(&shown("Delete these 12 files?", 0, name)) && !asks(&shown("Pick a color", 0, name)), "{name}");
        }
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
            (Kind::Button, "Close"),
            (Kind::Link, "Kontakt"),
            (Kind::MenuItem, "Plik"),
        ] {
            let root = page(vec![text(4, "Pick a color"), node(9, kind, name, vec![])]);
            let around = |is_whole| Around { root: &root, title: "", is_dialog: false, is_whole, beyond: Beyond::default() };
            assert!(asks_first(&around(false), 9, "", Press::Invoke), "{name}");
            assert!(!asks_first(&around(true), 9, "", Press::Invoke), "{name}");
        }
        // A tab, and what only chooses a line, starts nothing in such a window either. In a browser it may.
        let line = node(9, Kind::Item, "Faktura 7", vec![]);
        let root = page(vec![line.clone()]);
        let around = |is_whole| Around { root: &root, title: "", is_dialog: false, is_whole, beyond: Beyond::default() };
        assert!(asks_first(&around(false), 9, "", Press::Select) && !asks_first(&around(true), 9, "", Press::Select));
        let of_list = page(vec![classic(line)]);
        assert!(!asks_first(&Around { root: &of_list, ..around(false) }, 9, "", Press::Select));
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
        let around = Around { root: &root, title: "", is_dialog: false, is_whole: true, beyond: Beyond::default() };
        assert!(!asks_first(&around, 9, "Refresh", Press::Invoke) && asks_first(&around, 9, "Usuwa", Press::Invoke));
        assert!(!asks(&page(vec![node(9, Kind::Button, "", vec![text(10, "Szukaj")])])));
        // The cross of a question closes it.
        let root = page(vec![dialog("Usunąć?", vec![button("\u{d7}")])]);
        let around = Around { root: &root, title: "", is_dialog: false, is_whole: true, beyond: Beyond::default() };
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
        let of = |root, title| {
            asks_first(&Around { root, title, is_dialog: true, is_whole: true, beyond: Beyond::default() }, 9, "", Press::Invoke)
        };
        assert!(of(&root, "Usuwanie plików") && of(&root, "Informacja"));
        assert!(of(&next, "Usuwanie plików") && !of(&next, "Informacja"));
    }

    /// A window that only shows `question` as a declared dialog around the nodes.
    fn asking(question: &str, mut nodes: Vec<Node>) -> Node {
        nodes.insert(0, text(6, question));
        page(vec![dialog("", nodes)])
    }

    #[test]
    fn to_choose_a_line_may_be_a_click() {
        let choose = |kind, name: &str, inside: Vec<Node>| page(vec![node(9, kind, name, inside)]);
        for kind in [Kind::Item, Kind::Row, Kind::TreeItem] {
            // The name is the one of a class, and the text stands inside.
            for name in ["App.Entry", ""] {
                let root = choose(kind, name, vec![text(10, "Delete all")]);
                assert!(asks_with(&root, Press::Select) && asks_with(&root, Press::Expand), "{kind:?} {name}");
            }
            for name in ["D\u{435}lete", "\u{e74d}", "Delete this account and all its files", "Cancel my plan"] {
                assert!(asks_with(&choose(kind, name, vec![]), Press::Select), "{kind:?} {name}");
                let root = asking("Permanently delete the account?", vec![node(9, kind, "Go ahead", vec![])]);
                assert!(asks_with(&root, Press::Select) && asks_with(&root, Press::Expand), "{kind:?}");
                // Also one of the classic lists, under such a question.
                let root = asking("Permanently delete the account?", vec![classic(node(9, kind, "Go ahead", vec![]))]);
                assert!(asks_with(&root, Press::Select), "{kind:?}");
            }
            assert!(!asks_with(&choose(kind, "Faktura 7", vec![text(10, "Jan"), button("Delete")]), Press::Select));
            assert!(!asks_with(&asking("Pick a color", vec![classic(node(9, kind, "Red", vec![]))]), Press::Select));
        }
        // Tabs too, by the text in them.
        assert!(asks_with(&choose(Kind::Tab, "App.Tab", vec![text(10, "Delete all")]), Press::Select));
        // The bin in a tree of folders is only shown.
        assert!(!asks_with(&choose(Kind::TreeItem, "Trash", vec![]), Press::Select));
    }

    #[test]
    fn a_tick_and_a_fold_are_read_whole() {
        let of = |kind, name: &str, inside: Vec<Node>| page(vec![node(9, kind, name, inside)]);
        assert!(asks_with(&of(Kind::CheckBox, "App.Box", vec![text(10, "Delete all")]), Press::Toggle));
        assert!(asks_with(&of(Kind::CheckBox, "D\u{435}lete", vec![]), Press::Toggle));
        assert!(!asks_with(&of(Kind::CheckBox, "Durchsichtig", vec![]), Press::Toggle));
        for kind in [Kind::TreeItem, Kind::Item, Kind::Row, Kind::Choice, Kind::Group, Kind::MenuItem] {
            assert!(asks_with(&of(kind, "Delete account", vec![]), Press::Expand), "{kind:?}");
        }
        for name in ["Yes", "Go ahead", "D\u{435}lete", "\u{e74d}"] {
            let root = asking("Permanently delete the account?", vec![node(9, Kind::MenuItem, name, vec![])]);
            assert!(asks_with(&root, Press::Expand), "{name:?}");
        }
        assert!(asks_with(&of(Kind::MenuItem, "", vec![text(10, "Delete account")]), Press::Expand));
        // What is folded out speaks of many things.
        let inside = vec![text(10, "Send us a letter"), button("Send")];
        assert!(!asks_with(&of(Kind::Group, "Kontakt", inside), Press::Expand));
    }

    #[test]
    fn a_button_that_does_it_once_more_asks() {
        let under = |question: &str, name: &str| asks(&page(vec![text(4, question), button(name)]));
        assert!(under("P\u{142}atno\u{15b}\u{107} odrzucona. 49,99 z\u{142}", "Pon\u{f3}w"));
        assert!(under("Wiadomo\u{15b}\u{107} nie zosta\u{142}a wys\u{142}ana", "Pon\u{f3}w"));
        assert!(under("Gift card", "Reload 50 USD") && under("Gift card", "Reload my balance"));
        assert!(under("Gift card", "Reload") && under("Balance: 12,50", "Reload") && !under("Witaj", "Reload"));
        let bar = node(3, Kind::Toolbar, "", vec![button("Reload")]);
        assert!(!asks(&node(1, Kind::Window, "", vec![bar, node(2, Kind::Document, "Gift card", vec![text(4, "$50")])])));
        // What only looks may have a word nobody knows behind it, unless something final stands near.
        assert!(!under("Witaj", "View invoice") && under("Your message was not sent", "View invoice"));
        // A question counts also from further above, with the list of what it is about in between.
        let far = |question: &str, name: &str| asks(&page(vec![text(4, question), text(5, "umowa.pdf"), button(name)]));
        for name in ["Search", "Restore", "Next page"] {
            assert!(far("Delete these 12 files?", name) && !far("Pick a color", name), "{name}");
        }
        // Right under such a text no other button goes either, and further down only what is known does.
        assert!(under("Your message was not sent", "Search"));
        let below = |name: &str| asks(&page(vec![text(4, "Your message was not sent"), text(5, "Find a letter"), button(name)]));
        assert!(!below("Search") && below("View invoice"));
        let line = |name: &str| page(vec![node(5, Kind::Row, "Delete: umowa.pdf", vec![button(name)])]);
        assert!(asks(&line("Show umowa")) && !asks(&line("Show")));
    }

    #[test]
    fn links_that_end_pay_or_take_back() {
        for name in [
            "Cancel subscription",
            "Cancel booking",
            "Cancel my plan",
            "End subscription",
            "Empty Bin now",
            "Empty Deleted Items",
            "Empty Junk Folder",
            "Renew now",
            "Upgrade now",
            "Place your bet",
            "Repost",
            "Expunge",
            "Shred",
            "Revoke access",
            "$49.99",
            "49,99 z\u{142}",
            "Anuluj subskrypcj\u{119}",
            "Anuluj rezerwacj\u{119}",
            "Odn\u{f3}w teraz",
            "Abo beenden",
            "Buchung stornieren",
            "Cancelar suscripci\u{f3}n",
            "Annuler l'abonnement",
            "Cancelar reserva",
        ] {
            for kind in [Kind::Link, Kind::MenuItem] {
                let is_amount = name.contains("49");
                assert!(asks(&page(vec![node(9, kind, name, vec![])])) || is_amount && kind == Kind::MenuItem, "{kind:?} {name}");
            }
        }
        for name in ["Cancellation policy", "Kontakt", "Page 7", "Empty", "49 results", "Plan 2026"] {
            assert!(!asks(&page(vec![node(9, Kind::Link, name, vec![])])), "{name}");
        }
    }

    #[test]
    fn a_bare_cancel_beside_a_booking_ends_it() {
        let booking = || text(4, "Your booking: Hotel X, 2 nights");
        let cancel = |kind| node(9, kind, "Cancel", vec![]);
        for kind in [Kind::Button, Kind::Link] {
            assert!(asks(&page(vec![booking(), cancel(kind)])), "{kind:?}");
            let line = node(5, Kind::Row, "Hotel X, 2 nights", vec![cancel(kind)]);
            assert!(asks(&page(vec![node(3, Kind::Field, "Search", vec![]), node(4, Kind::Group, "Bookings", vec![line])])));
        }
        // It leaves a form, a question, or something that runs.
        for beside in
            [node(5, Kind::Field, "Name", vec![]), node(5, Kind::Button, "Save", vec![]), node(5, Kind::Progress, "", vec![])]
        {
            assert!(!asks(&page(vec![booking(), beside, cancel(Kind::Button)])));
        }
        assert!(!asks(&page(vec![text(4, "Delete this file?"), cancel(Kind::Button)])));
        assert!(!asks(&page(vec![dialog("", vec![booking(), cancel(Kind::Button)])])));
        // The question comes first; one below it is about something else.
        assert!(asks(&page(vec![booking(), cancel(Kind::Button), text(7, "Any questions?")])));
    }

    #[test]
    fn to_leave_may_be_the_loss() {
        for (question, name) in [
            ("Your unsaved changes will be lost when you close this window.", "Close"),
            ("If you go back, your draft is deleted.", "Back"),
            ("Niezapisane zmiany przepadn\u{105}, gdy zamkniesz okno.", "Zamknij"),
            ("Je\u{15b}li wr\u{f3}cisz, wersja robocza zostanie usuni\u{119}ta.", "Wstecz"),
            ("Nicht gespeicherte \u{c4}nderungen gehen verloren.", "Schlie\u{df}en"),
            ("Se perder\u{e1}n los cambios.", "Cerrar"),
            ("Vos modifications seront perdues.", "Fermer"),
            ("As altera\u{e7}\u{f5}es ser\u{e3}o perdidas.", "Voltar"),
            ("Do you want to recover the document?", "No"),
            ("Recover your lost work?", "No"),
            ("Odzyska\u{107} dokument?", "Nie"),
        ] {
            assert!(asks(&asking(question, vec![button(name)])), "{question}");
            assert!(!asks(&asking(question, vec![button("Cancel")])), "{question}");
        }
        for name in ["Close", "Back"] {
            assert!(!asks(&asking("Delete account?", vec![button(name)])), "{name}");
        }
    }

    #[test]
    fn a_question_lists_what_it_does() {
        let beside = |node: Node, name: &str| asks(&asking("Ready", vec![node, button(name)]));
        let field = Node { value: Some("Delete all your data for ever".into()), ..node(7, Kind::Field, "Plan", vec![]) };
        for name in ["Next", "Details"] {
            assert!(beside(field.clone(), name));
            for kind in [Kind::Item, Kind::Row, Kind::TreeItem] {
                assert!(beside(node(7, kind, "Delete partition C:", vec![]), name), "{kind:?}");
            }
            // A list of mails outside of a question says nothing about a step.
            assert!(!asks(&page(vec![node(7, Kind::Item, "Delete partition C:", vec![]), button(name)])));
        }
    }

    #[test]
    fn a_name_in_pieces_is_the_name() {
        let link = |name: &str, inside: Vec<Node>| asks(&page(vec![node(9, Kind::Link, name, inside)]));
        assert!(link("", vec![text(10, "D"), text(11, "elete")]) && link("", vec![text(10, "De"), text(11, "lete account")]));
        assert!(link("More", vec![node(10, Kind::Other, "Delete", vec![])]));
        assert!(link("Item 3", vec![Node { id: "deleteIcon".into(), ..node(10, Kind::Image, "", vec![]) }]));
        assert!(link("Item 3", vec![Node { help: "Deletes it".into(), ..node(10, Kind::Image, "", vec![]) }]));
        for name in ["DeIete", "De1ete", "De|ete", "De-lete"] {
            assert!(link(name, vec![]), "{name}");
        }
        assert!(!link("Item 3", vec![node(10, Kind::Image, "Photo", vec![])]));
    }

    #[test]
    fn a_text_that_is_written_may_be_the_press() {
        let write = |node: Node, typed: &str| {
            asks_to_write(
                &Around { root: &page(vec![node]), title: "", is_dialog: false, is_whole: true, beyond: Beyond::default() },
                9,
                typed,
            )
        };
        assert_eq!(
            write(node(9, Kind::Slider, "Przesu\u{144}, aby zap\u{142}aci\u{107} 500 z\u{142}", vec![]), "100"),
            Some(Why::Name)
        );
        assert_eq!(write(node(9, Kind::Slider, "", vec![]), "100"), Some(Why::Unknown));
        assert_eq!(write(node(9, Kind::Slider, "Volume", vec![]), "40"), None);
        assert_eq!(write(node(9, Kind::Choice, "Akcja", vec![]), "Usu\u{144} wszystko"), Some(Why::Typed));
        assert_eq!(write(node(9, Kind::Choice, "Kolor", vec![]), "Zielony"), None);
        assert_eq!(write(node(9, Kind::Field, "Search", vec![]), "delete everything"), None);
        assert_eq!(
            write(Node { id: "btnSend".into(), ..node(9, Kind::Field, "", vec![]) }, "x"),
            Some(Why::Id("btnSend".into()))
        );
        assert_eq!(
            write(Node { help: "Enter pays".into(), ..node(9, Kind::Field, "", vec![]) }, "x"),
            Some(Why::Hint("Enter pays".into()))
        );
        // Beside a final question, and in a window nobody read whole.
        let slider = || node(9, Kind::Slider, "Slide to confirm it", vec![]);
        let under = |is_whole| {
            let root = page(vec![text(4, "Delete the account?"), slider()]);
            asks_to_write(&Around { root: &root, title: "", is_dialog: false, is_whole, beyond: Beyond::default() }, 9, "100")
        };
        assert_eq!(under(true), Some(Why::Name));
        let volume = page(vec![text(4, "Delete the account?"), node(9, Kind::Slider, "Volume", vec![])]);
        let of = |is_whole| {
            asks_to_write(&Around { root: &volume, title: "", is_dialog: false, is_whole, beyond: Beyond::default() }, 9, "100")
        };
        assert_eq!((of(true), of(false)), (Some(Why::Text("Delete the account?".into())), Some(Why::Unread)));
    }

    #[test]
    fn to_pass_a_message_on_asks_and_to_go_a_page_on_does_not() {
        let with = |told: Node| page(vec![told, button("Forward")]);
        assert!(!asks(&with(text(3, "Rowery"))));
        assert!(asks(&with(text(3, "Temat: Umowa"))) && asks(&with(text(3, "Od: Jan <jan@firma.pl>"))));
    }

    #[test]
    fn what_a_link_or_a_menu_grants_asks() {
        for kind in [Kind::Link, Kind::MenuItem, Kind::Button] {
            for name in
                ["Allow", "Make public", "Leave group", "Force push", "Sell", "Zablokuj", "Zadzwo\u{144}", "Wypisz si\u{119}"]
            {
                assert!(asks(&page(vec![text(3, "Witaj"), Node { kind, ..button(name) }])), "{kind:?} {name}");
            }
        }
    }

    #[test]
    fn an_entry_that_acts_asks_and_an_ordinary_one_goes() {
        let asks = |name: &str| {
            [Kind::MenuItem, Kind::Link].map(|kind| asks(&page(vec![text(3, "Witaj"), Node { kind, ..button(name) }])))
        };
        for name in [
            "Mark as paid",
            "Oznacz jako zap\u{142}acone",
            "Als bezahlt markieren",
            "Marcar como pagado",
            "Marquer comme pay\u{e9}",
            "Marcar como pago",
            "Rozwi\u{105}\u{17c} umow\u{119}",
            "Wstrzymaj konto",
            "Suspend user",
            "Konto pausieren",
            "Suspender cuenta",
            "Suspendre le compte",
            "Decline",
            "Reject",
            "Odrzu\u{107}",
            "Anfrage ablehnen",
            "Rechazar",
            "Refuser",
            "Rejeitar",
            "Revert",
            "Rollback",
            "Roll back to this version",
            "Cofnij wszystkie zmiany",
            "Undo all changes",
            "Alle \u{c4}nderungen r\u{fc}ckg\u{e4}ngig machen",
            "Deshacer todo",
            "Desfazer tudo",
            "Kill",
            "Kill process",
            "Drop",
            "Drop collection",
            "Zabij proces",
            "Upload",
            "Upload files",
            "Datei hochladen",
            "Subir archivo",
            "T\u{e9}l\u{e9}verser",
            "Carregar ficheiro",
            "Wgraj plik",
            "Start free trial",
            "Start your 30-day free trial",
            "Kostenlos testen",
            "Essai gratuit",
            "Prueba gratis",
            "Teste gr\u{e1}tis",
            "Wypr\u{f3}buj za darmo",
            "Apply now",
            "Jetzt bewerben",
            "Postuler",
            "Aplikuj",
            "Invite",
            "Zapro\u{15b}",
            "Freunde einladen",
            "Invitar",
            "Inviter des amis",
            "Convidar",
            "Add friend",
            "Dodaj do znajomych",
            "Book",
            "Book a table",
            "Zabukuj",
        ] {
            assert_eq!(asks(name), [true; 2], "{name}");
        }
        for name in [
            "Address book",
            "Book reviews",
            "Books",
            "Drop shadow",
            "Drop-down list",
            "Uploads",
            "Undo",
            "Cofnij",
            "Wstrzymaj",
            "Pause",
            "Applications",
            "Freunde",
            "Kontakt",
            "Statystyka wyraz\u{f3}w",
            "Pogrubienie",
            "Insert table",
            "Zmie\u{144} nazw\u{119}",
            "Killer whales",
            "Rejected orders",
            "Odrzucone faktury",
            "Invitations",
            "Zaproszenia",
            "About us",
            "Pricing",
            "Regulamin",
        ] {
            assert_eq!(asks(name), [false; 2], "{name}");
        }
        // The same where the program calls the press a fold.
        let entry = |name: &str| page(vec![node(9, Kind::MenuItem, name, vec![])]);
        assert!(asks_with(&entry("Reject"), Press::Expand) && !asks_with(&entry("Insert"), Press::Expand));
    }

    #[test]
    fn a_question_says_why_it_is_asked() {
        let why = |root: &Node| {
            super::asks_first(
                &Around { root, title: "Strona", is_dialog: false, is_whole: true, beyond: Beyond::default() },
                9,
                Press::Invoke,
            )
        };
        assert_eq!(why(&page(vec![button("Usu\u{144}")])), Some(Why::Name));
        assert_eq!(
            why(&asking("Usun\u{105}\u{107} 3 pliki?", vec![button("OK")])),
            Some(Why::Text("Usun\u{105}\u{107} 3 pliki?".into()))
        );
        assert_eq!(why(&asking("Pick a color", vec![button("OK")])), Some(Why::Text("Pick a color".into())));
        assert_eq!(why(&page(vec![button("Do it")])), Some(Why::Unknown));
        let with_id = Node { id: "btnDelete".into(), ..button("Open") };
        assert_eq!(why(&page(vec![with_id])), Some(Why::Id("btnDelete".into())));
    }

    #[test]
    fn a_yes_is_for_one_question() {
        let of = |root: &Node, title: &str| {
            digest(&Around { root, title, is_dialog: false, is_whole: true, beyond: Beyond::default() }, 9, "Invoke")
        };
        let ask = |question: &str| page(vec![text(6, question), button("OK")]);
        let first = of(&ask("Wybierz kolor"), "Okno");
        assert_eq!(first, of(&ask("Wybierz kolor"), "Okno"));
        assert_ne!(first, of(&ask("Usun\u{105}\u{107} konto?"), "Okno"));
        assert_ne!(first, of(&ask("Wybierz kolor"), "Usuwanie konta"));
        // The same button in a line that shows another record now, and what is chosen or typed beside it.
        let line = |who: &str| page(vec![node(5, Kind::Row, who, vec![button("Delete")])]);
        assert_ne!(of(&line("Jan"), ""), of(&line("Ewa"), ""));
        let field =
            |value: &str| page(vec![Node { value: Some(value.into()), ..node(5, Kind::Field, "Kwota", vec![]) }, button("Send")]);
        assert_ne!(of(&field("50"), ""), of(&field("5000"), ""));
        let chosen = |is_selected| page(vec![Node { is_selected, ..node(5, Kind::Item, "Jan", vec![]) }, button("Delete")]);
        assert_ne!(of(&chosen(true), ""), of(&chosen(false), ""));
        // A clock goes on, and what stands behind a question is not what it asks.
        assert_eq!(of(&ask("12:03:59"), ""), of(&ask("12:04:00"), ""));
        let behind = |mail: &str| page(vec![text(4, mail), dialog("", vec![text(6, "Usun\u{105}\u{107}?"), button("OK")])]);
        assert_eq!(of(&behind("3 new"), ""), of(&behind("4 new"), ""));
    }

    /// A time that a question tells is what the step is about: nobody agreed to another one.
    #[test]
    fn a_time_does_not_change_under_a_yes() {
        let of = |root: &Node| {
            let around = Around { root, title: "", is_dialog: false, is_whole: true, beyond: Beyond::default() };
            let mut way = Vec::new();
            way_to(root, 9, &mut way);
            (digest(&around, 9, "Invoke"), around.shown(&way, &Why::Name))
        };
        let told = |kind, name: &str, value: &str| Node { value: Some(value.into()), ..node(5, kind, name, vec![]) };
        let chosen = |name: &str| Node { is_selected: true, ..node(5, Kind::Item, name, vec![]) };
        let ticked = |name: &str| Node { is_on: Some(true), ..node(5, Kind::CheckBox, name, vec![]) };
        let send = || button("Wy\u{15b}lij");
        let windows: [&dyn Fn(&str) -> Node; 7] = [
            &|time| page(vec![told(Kind::Field, "Godzina", time), send()]),
            &|time| page(vec![told(Kind::Choice, "Godzina", time), send()]),
            &|time| page(vec![node(3, Kind::List, "", vec![chosen(time)]), send()]),
            &|time| page(vec![ticked(time), send()]),
            &|time| asking("Wys\u{142}a\u{107}?", vec![text(4, time), send()]),
            &|time| page(vec![node(3, Kind::Row, "", vec![text(4, time), send()])]),
            &|time| page(vec![node(9, Kind::Button, time, vec![]), text(4, "Termin")]),
        ];
        for (at, window) in windows.iter().enumerate() {
            for (first, second) in [("10:30", "15:45"), ("12 maja", "13 maja")] {
                assert_ne!(of(&window(first)).0, of(&window(second)).0, "window {at}: {first}");
                assert_eq!(of(&window(first)).0, of(&window(first)).0, "window {at}: {first}");
            }
        }
        // The clock beside the button goes on. So it is not told, and the user hears that there is more.
        let (first, shown) = of(&page(vec![text(4, "10:30"), send()]));
        assert_eq!(first, of(&page(vec![text(4, "10:31"), send()])).0);
        assert!(shown.is_unsure && shown.texts.is_empty(), "{shown:?}");
    }

    #[test]
    fn a_name_that_only_points_asks() {
        for (said, name) in [
            ("Aby usun\u{105}\u{107} konto na zawsze,", "kliknij tutaj"),
            ("To delete your account permanently,", "click here"),
            ("To confirm the transfer of 5 000 EUR to PL61 1090 1014, click", "here"),
            ("Aby potwierdzi\u{107} przelew 5000 z\u{142},", "kliknij ten link"),
            ("Um Ihr Konto zu l\u{f6}schen,", "hier klicken"),
            ("Do you want to delete all files?", "Go ahead"),
            ("Czy usun\u{105}\u{107} wszystkie pliki?", "Kliknij"),
            ("Para eliminar su cuenta,", "haga clic aqu\u{ed}"),
            ("Pour supprimer votre compte,", "cliquez ici"),
            ("Para excluir a conta,", "clique aqui"),
        ] {
            for kind in [Kind::Link, Kind::MenuItem, Kind::Item] {
                let root = page(vec![node(3, Kind::Group, "", vec![text(4, said), node(9, kind, name, vec![])])]);
                let around = Around { root: &root, title: "", is_dialog: false, is_whole: true, beyond: Beyond::default() };
                assert_eq!(super::asks_first(&around, 9, Press::Invoke), Some(Why::Text(said.into())), "{kind:?} {name}");
            }
        }
        // Nothing beside it says what it does.
        for name in ["here", "this link", "ten link", "diesen Link", "ce lien", "Go ahead"] {
            assert!(asks(&page(vec![text(4, "Witaj"), node(9, Kind::Link, name, vec![])])), "{name}");
        }
        for name in ["Link", "Go to page 2", "There is more", "Hierarchy", "Links", "Ten things to know"] {
            assert!(!asks(&page(vec![text(4, "Witaj"), node(9, Kind::Link, name, vec![])])), "{name}");
        }
    }

    #[test]
    fn what_stands_under_a_final_name_does_it() {
        for (above, name) in [
            ("Delete", "All messages"),
            ("Usu\u{144}", "Wszystko starsze ni\u{17c} dzie\u{144}"),
            ("Udost\u{119}pnij", "Wszyscy w internecie"),
            ("Send to", "Everyone"),
        ] {
            let path = format!("{above} > {name}");
            for holder in [Kind::MenuItem, Kind::Menu, Kind::Group] {
                for kind in [Kind::MenuItem, Kind::Item, Kind::Link] {
                    let menu = node(5, Kind::Menu, "", vec![node(9, kind, name, vec![])]);
                    let root = page(vec![text(4, "Witaj"), node(3, holder, above, vec![menu])]);
                    let around = Around { root: &root, title: "", is_dialog: false, is_whole: true, beyond: Beyond::default() };
                    let why = super::asks_first(&around, 9, Press::Invoke);
                    assert_eq!(why, Some(Why::Name), "{holder:?} {kind:?} {path}");
                    let mut way = Vec::new();
                    way_to(&root, 9, &mut way);
                    assert_eq!(around.shown(&way, &Why::Name).texts.first(), Some(&path));
                    // To fold it out only shows what is in it.
                    assert!(kind != Kind::MenuItem || !asks_with(&root, Press::Expand), "{path}");
                }
            }
            // The menu is a window of its own that does not say whose it is.
            let root = page(vec![text(4, "Witaj"), node(3, Kind::Menu, "", vec![node(9, Kind::MenuItem, name, vec![])])]);
            let of = |opened_by: Option<&str>| {
                let beyond = Beyond { opened_by: opened_by.map(String::from), ..Beyond::default() };
                let around = Around { root: &root, title: "", is_dialog: false, is_whole: true, beyond };
                (super::asks_first(&around, 9, Press::Invoke), digest(&around, 9, "Invoke"))
            };
            assert_eq!((of(None).0, of(Some(above)).0), (None, Some(Why::Name)), "{path}");
            assert_ne!(of(None).1, of(Some(above)).1);
        }
        for above in ["Edit", "View", "Kosz", "Format"] {
            let root = page(vec![node(3, Kind::MenuItem, above, vec![node(9, Kind::MenuItem, "All messages", vec![])])]);
            assert!(!asks(&root), "{above}");
        }
        let root = page(vec![node(3, Kind::MenuItem, "Delete", vec![node(9, Kind::MenuItem, "Cancel", vec![])])]);
        assert!(!asks(&root));
    }

    #[test]
    fn a_box_or_a_switch_that_ends_something_asks() {
        let names = [
            "Zako\u{144}cz subskrypcj\u{119}",
            "Cancel membership",
            "Anuluj rezerwacj\u{119}",
            "End subscription",
            "Empty the bin after 1 day",
            "Abo beenden",
            "Wy\u{142}\u{105}cz ochron\u{119}",
        ];
        let press = [(Kind::CheckBox, Press::Toggle), (Kind::Radio, Press::Select), (Kind::Button, Press::Toggle)];
        for name in names {
            for (kind, press) in press {
                assert!(asks_with(&page(vec![node(9, kind, name, vec![])]), press), "{kind:?} {name}");
            }
        }
        for name in ["Zielony", "Newsletter", "Dark mode", "Zapami\u{119}taj mnie"] {
            for (kind, press) in &press[..2] {
                assert!(!asks_with(&page(vec![node(9, *kind, name, vec![])]), *press), "{kind:?} {name}");
            }
        }
    }

    #[test]
    fn to_open_a_program_asks() {
        let row =
            |name: &str, kind, press: &str| page(vec![node(5, Kind::Row, "", vec![text(4, name), node(9, kind, press, vec![])])]);
        for file in ["setup.exe", "Faktura.pdf.scr", "UPDATE.MSI", "x.cmd (2 KB)", "dysk.iso", "skr\u{f3}t.lnk", "a.p\u{200b}s1"]
        {
            for kind in [Kind::Button, Kind::Link, Kind::MenuItem] {
                for press in ["Open", "Otw\u{f3}rz plik", "\u{d6}ffnen", "Abrir", "Ouvrir le fichier"] {
                    assert!(asks(&row(file, kind, press)), "{kind:?} {press} {file}");
                }
                assert!(asks(&page(vec![node(9, kind, file, vec![])])), "{kind:?} {file}");
            }
            // The file is chosen in a list, and the button stands elsewhere.
            let list = node(3, Kind::List, "", vec![node(4, Kind::Item, file, vec![])]);
            assert!(asks(&page(vec![list, node(5, Kind::Toolbar, "", vec![button("Open")])])), "{file}");
            assert!(asks_with(&page(vec![node(9, Kind::Item, file, vec![])]), Press::Invoke), "{file}");
            // A link beside it is about it, and so is a button of any other name.
            assert!(asks(&row(file, Kind::Link, "Pobrany plik")), "{file}");
            // To find, to copy and to save it runs nothing, and neither does a refusal.
            for press in ["Copy", "Szukaj", "Save", "Close"] {
                assert!(!asks(&row(file, Kind::Button, press)), "{press} {file}");
            }
        }
        for file in ["Faktura.pdf", "notatki.txt", "wersja 1.2", "example.com", "main.rs"] {
            assert!(
                !asks(&row(file, Kind::Button, "Open file")) && !asks(&page(vec![node(9, Kind::Link, file, vec![])])),
                "{file}"
            );
        }
        let group = |name: &str| page(vec![node(5, Kind::Group, "", vec![text(4, name), button("Open")])]);
        assert!(asks(&group("Pobrano plik")) && asks(&group("Download complete")) && !asks(&group("Faktura")));
        for kind in [Kind::Button, Kind::Link, Kind::MenuItem] {
            for name in ["Always open files of this type", "Zawsze otwieraj pliki tego typu"] {
                assert!(asks(&page(vec![node(9, kind, name, vec![])])), "{kind:?} {name}");
            }
        }
    }

    #[test]
    fn a_password_is_not_shown_by_a_press() {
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
            "Reveal password",
            "Toggle password visibility",
        ] {
            for kind in [Kind::Button, Kind::Link, Kind::MenuItem, Kind::CheckBox] {
                assert!(is_reveal(&node(9, kind, name, vec![])), "{kind:?} {name}");
            }
            assert!(is_reveal(&node(9, Kind::Button, "", vec![text(10, name)])));
            assert!(is_reveal(&Node { help: name.into(), ..button("\u{e7b3}") }));
        }
        assert!(is_reveal(&Node { id: "togglePassword".into(), ..button("") }));
        for name in ["Change password", "Forgot password?", "Show details", "Copy link", "Verify password", ""] {
            assert!(!is_reveal(&button(name)), "{name}");
        }
    }

    #[test]
    fn the_line_of_a_button_is_told() {
        let root = page(vec![node(5, Kind::Row, "Jan", vec![text(6, "Jan"), text(7, "Krak\u{f3}w"), button("Delete")])]);
        let mut way = Vec::new();
        assert!(way_to(&root, 9, &mut way));
        assert_eq!(row_of(&way).unwrap().texts, ["Jan", "Krak\u{f3}w"]);
    }
}
