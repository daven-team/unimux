//! A window through UI Automation: read with few calls, used without the mouse, the keyboard or the focus.

use std::collections::{HashMap, HashSet};
use std::hash::{Hash, Hasher};
use std::time::{Duration, Instant};

use windows::Win32::Foundation::{E_ACCESSDENIED, E_FAIL, E_INVALIDARG, E_NOINTERFACE, E_NOTIMPL};
use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
use windows::Win32::System::Ole::{SafeArrayAccessData, SafeArrayGetLBound, SafeArrayGetUBound, SafeArrayUnaccessData};
use windows::Win32::System::Variant::{VARIANT, VT_ARRAY, VT_I4, VT_UNKNOWN};
use windows::Win32::UI::Accessibility::*;
use windows::core::{BSTR, Interface, Result as ComResult};

use super::final_press::Beyond;
use super::{Hwnd, Rect, program};
use crate::helper::Numbers;
use crate::kept;
use crate::model::{ControlError, Direction, MAX_DOCUMENT, MAX_ELEMENTS, MAX_SEARCHED, Step, StepKind};
use crate::policy::is_vault_address;
use crate::text::{Kind, Node};

/// How long Windows looks for a program behind a window, and how long one answer of it may take (milliseconds).
const CONNECT: u32 = 1500;
const ANSWER: u32 = 2000;
/// How long a window may be read step by step when it does not give everything at once.
const SLOW_READ: Duration = Duration::from_millis(2500);
/// How long a window that took longer, and one that stumbled over the large answer (a classic choice does while it is open),
/// is read part by part.
const STAYS_SLOW: Duration = Duration::from_secs(60);
const STAYS_ODD: Duration = Duration::from_secs(4);
/// Windows inside of a window that can still be asked for at once: each costs one or two milliseconds.
const MAX_PARTS: usize = 600;
/// Fields asked one by one for their value then.
const MAX_SLOW_VALUES: usize = 60;
const MAX_NESTING: usize = 60;
/// Characters of a field that is written anew without a question. Windows tells 4096 of a classic one and not that there are
/// more, and they would be lost.
const MAX_LINE: usize = 4000;
/// Documents read for one look.
const MAX_DOCUMENTS: usize = 3;
/// Elements out of sight that are read for a question.
const MAX_BEYOND: i32 = 400;
/// So many chosen lines out of sight behind a question are read, and so far up the holder of an element is looked for.
const MAX_CHOSEN: i32 = 100;
const MAX_CLIMB: usize = 8;

const E_NOT_ENABLED: i32 = UIA_E_ELEMENTNOTENABLED as i32;
const E_GONE: i32 = UIA_E_ELEMENTNOTAVAILABLE as i32;
const E_TIMEOUT: i32 = UIA_E_TIMEOUT as i32;
/// Answers of a program that did not do what was asked.
const NOT_DONE: [i32; 7] = [
    UIA_E_NOTSUPPORTED as i32,
    UIA_E_INVALIDOPERATION as i32,
    E_NOTIMPL.0,
    E_NOINTERFACE.0,
    E_ACCESSDENIED.0,
    E_INVALIDARG.0,
    E_FAIL.0,
];

/// What an element can do from behind.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct Patterns {
    pub invoke: bool,
    pub toggle: bool,
    pub select: bool,
    pub expand: bool,
    pub value: bool,
    pub range: bool,
    pub scroll: bool,
    pub text: bool,
}

/// How an element is pressed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Press {
    Invoke,
    Toggle,
    Select,
    Expand,
    Collapse,
}

/// Whose controls an element belongs to. Windows speaks for the classic ones, and it opens the items of their lists and their
/// menus with the real mouse (seen on a desktop without one: nothing happened). So these two are left alone.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Maker {
    Classic,
    /// Windows Forms: the lists are the classic ones, the menus are not.
    Forms,
    /// It does not say.
    Unknown,
    Other,
}

/// What a press on an element does; None when nothing works from behind.
pub fn press_of(kind: Kind, has: Patterns, maker: Maker, is_open: Option<bool>, double: bool) -> Option<Press> {
    let is_item = matches!(kind, Kind::Item | Kind::Row | Kind::TreeItem);
    let has = Patterns {
        invoke: has.invoke && !(is_item && matches!(maker, Maker::Classic | Maker::Forms)),
        expand: has.expand && !(kind == Kind::MenuItem && maker == Maker::Classic),
        ..has
    };
    // To choose an item is not to open it.
    let has = Patterns { select: has.select && !(double && is_item), ..has };
    let fold = has.expand.then_some(if is_open == Some(true) { Press::Collapse } else { Press::Expand });
    let (invoke, toggle) = (has.invoke.then_some(Press::Invoke), has.toggle.then_some(Press::Toggle));
    let select = has.select.then_some(Press::Select);
    match kind {
        Kind::CheckBox => toggle.or(invoke),
        Kind::Radio | Kind::Tab => select.or(invoke).or(toggle),
        Kind::Item | Kind::Row | Kind::TreeItem if double => invoke.or(fold),
        Kind::Item | Kind::Row | Kind::TreeItem => select.or(invoke).or(toggle).or(fold),
        Kind::Choice => fold.or(invoke),
        Kind::MenuItem => fold.or(invoke).or(toggle).or(select),
        _ => invoke.or(toggle).or(select).or(fold),
    }
}

/// An element of the last look, to be used later.
#[derive(Clone)]
pub struct Element {
    com: IUIAutomationElement,
    pub number: u32,
    pub parent: u32,
    pub kind: Kind,
    pub name: String,
    pub id: String,
    pub help: String,
    pub pid: u32,
    pub rect: Rect,
    pub is_secret: bool,
    /// A document that is a text field of its program ([`Node::is_box`]).
    pub is_box: bool,
    pub is_enabled: bool,
    pub is_open: Option<bool>,
    pub has: Patterns,
    pub maker: Maker,
}

/// One look at a window.
pub struct Seen {
    pub root: Node,
    pub elements: HashMap<u32, Element>,
    /// Places nobody may see: password fields, and parts another program draws.
    pub hidden: Vec<Rect>,
    /// Something in it belongs to a program the user did not allow, and was left out.
    pub has_foreign: bool,
    /// Everything visible was read. When it was not, a password field may be missing in `hidden`.
    pub is_whole: bool,
    /// The program was asked for every value in it and answered.
    pub has_values: bool,
    pub is_dialog: bool,
    /// The addresses of the pages in it, by the number of the document. The first one is the page itself, if there is one.
    pub addresses: Vec<(u32, String)>,
}

impl Seen {
    /// Nobody uses this element, and no picture shows it.
    fn cover(&mut self, number: u32) {
        let element = self.elements.get_mut(&number);
        let rect = element.map(|element| {
            element.is_secret = true;
            element.rect
        });
        match rect.filter(|rect| !rect.is_empty()) {
            Some(rect) => self.hidden.push(rect),
            None => self.is_whole = false,
        }
    }

    /// The places of what may be a code, and of what an agent typed as one, for a picture; None when one of them is not known.
    pub fn places_of_codes(&self, codes: &[String]) -> Option<Vec<Rect>> {
        let numbers = kept::places_of_codes(&self.root, codes);
        let place = |number: u32| self.elements.get(&number).map(|element| element.rect).filter(|rect| !rect.is_empty());
        numbers.into_iter().map(place).collect()
    }

    /// Whether the page in the window of a browser is a store of passwords, by its address.
    pub fn shows_vault(&self) -> bool {
        self.addresses.first().is_some_and(|(_, address)| is_vault_address(address))
    }

    /// Takes the pages of such a store out that are drawn inside of another page, or beside it.
    pub fn hide_inner_vaults(&mut self) {
        fn take(node: &mut Node, is: &dyn Fn(u32) -> bool, out: &mut Vec<Node>) {
            let (inner, rest) = std::mem::take(&mut node.children).into_iter().partition(|child| is(child.number));
            node.children = rest;
            out.extend(inner);
            node.children.iter_mut().for_each(|child| take(child, is, out));
        }
        fn forget(node: &Node, elements: &mut HashMap<u32, Element>) {
            elements.remove(&node.number);
            node.children.iter().for_each(|child| forget(child, elements));
        }
        let vaults: Vec<u32> =
            self.addresses.iter().skip(1).filter(|(_, address)| is_vault_address(address)).map(|(number, _)| *number).collect();
        let mut taken = Vec::new();
        take(&mut self.root, &|number| vaults.contains(&number), &mut taken);
        for node in taken {
            self.has_foreign = true;
            match self.elements.get(&node.number).map(|element| element.rect).filter(|rect| !rect.is_empty()) {
                Some(rect) => self.hidden.push(rect),
                None => self.is_whole = false,
            }
            forget(&node, &mut self.elements);
        }
    }
}

pub struct Reader {
    uia: IUIAutomation,
    /// Everything visible below an element, in one call.
    tree: IUIAutomationCacheRequest,
    one: IUIAutomationCacheRequest,
    values: IUIAutomationCacheRequest,
    /// The facts and the value of an element out of sight.
    beyond: IUIAutomationCacheRequest,
    visible: IUIAutomationCondition,
    is_beyond: IUIAutomationCondition,
    /// One out of sight that is chosen, and a part in sight that goes on out of sight.
    is_chosen_beyond: IUIAutomationCondition,
    goes_on: IUIAutomationCondition,
    has_value: IUIAutomationCondition,
    numbers: HashMap<Vec<i32>, u32>,
    /// The number given last.
    pub next: u32,
    /// Windows that did not give everything at once, and until when they are not asked for it again.
    slow: HashMap<Hwnd, Instant>,
    secrets: Secrets,
}

/// Fields that were seen as password fields once. A button with an eye turns one into an ordinary field, or puts another one
/// with the same name in its place: what stands in it is a password all the same, as long as this process lives.
#[derive(Default)]
struct Secrets {
    fields: HashSet<Vec<i32>>,
    /// By the window and the name of the field.
    names: HashSet<(Hwnd, String)>,
    /// Fields an agent typed something into that may be a code. An earlier helper may have done that.
    codes: HashSet<Vec<i32>>,
}

impl Secrets {
    fn remember(&mut self, window: Hwnd, key: &[i32], name: &str) {
        self.fields.insert(key.to_vec());
        if !name.trim().is_empty() {
            self.names.insert((window, name.trim().to_string()));
        }
    }

    fn has(&self, window: Hwnd, key: &[i32], element: &Element) -> bool {
        self.fields.contains(key)
            || (element.kind == Kind::Field || element.is_box) && self.names.contains(&(window, element.name.trim().to_string()))
    }
}

/// Why a window could not be read or used.
pub fn why(error: &windows::core::Error) -> ControlError {
    match error.code().0 {
        E_NOT_ENABLED => ControlError::Disabled,
        E_GONE => ControlError::Changed,
        E_TIMEOUT => ControlError::NotResponding { program: String::new() },
        _ => ControlError::NotFromHere,
    }
}

/// What came of an act that was sent. No answer in time is one that takes long, a question that opened for example.
fn acted(result: ComResult<()>) -> Result<(), ControlError> {
    let Err(error) = result else { return Ok(()) };
    match error.code().0 {
        E_TIMEOUT => Ok(()),
        E_NOT_ENABLED => Err(ControlError::Disabled),
        code if NOT_DONE.contains(&code) => Err(ControlError::NotFromHere),
        // The program went away in the middle: it may have been because of the act.
        _ => Err(ControlError::MayHaveHappened { step: Box::new(Step::new(StepKind::Pressed, None)), why: None }),
    }
}

/// What a document shows, and the whole of it.
type Texts = Option<(String, Option<String>)>;

/// Numbers of elements that do not say what tells them from others (the entries of a menu): by their place.
type Places = HashMap<(u32, Kind, String), i32>;

struct Building<'a> {
    numbers: &'a mut HashMap<Vec<i32>, u32>,
    next: &'a mut u32,
    secrets: &'a mut Secrets,
    window: Hwnd,
    /// The process of the window.
    pid: u32,
    places: Places,
    parts: HashMap<u32, bool>,
    is_part: &'a mut dyn FnMut(u32) -> bool,
    keys: HashMap<Vec<i32>, u32>,
    seen: Seen,
}

impl Reader {
    /// On a thread of the multi-threaded apartment.
    /// The numbers go on after the `last` ones an earlier helper gave.
    pub fn new(last: &Numbers) -> ComResult<Self> {
        // SAFETY: COM is started on this thread; every call is a plain method call on objects that live here.
        unsafe {
            let uia: IUIAutomation = CoCreateInstance(&CUIAutomation8, None, CLSCTX_INPROC_SERVER)?;
            if let Ok(uia) = uia.cast::<IUIAutomation2>() {
                // Off: otherwise a press would take the focus to the element.
                uia.SetAutoSetFocus(false)?;
                uia.SetConnectionTimeout(CONNECT)?;
                uia.SetTransactionTimeout(ANSWER)?;
            }
            let is = |property, value: bool| uia.CreatePropertyCondition(property, &VARIANT::from(value));
            let visible =
                uia.CreateAndCondition(&is(UIA_IsControlElementPropertyId, true)?, &is(UIA_IsOffscreenPropertyId, false)?)?;
            // The value of a password field is not even asked for.
            let open = uia.CreateAndCondition(&visible, &is(UIA_IsPasswordPropertyId, false)?)?;
            let has_value = uia.CreateAndCondition(&open, &is(UIA_IsValuePatternAvailablePropertyId, true)?)?;
            let is_away =
                uia.CreateAndCondition(&is(UIA_IsControlElementPropertyId, true)?, &is(UIA_IsOffscreenPropertyId, true)?)?;
            let is_beyond = uia.CreateAndCondition(&is_away, &is(UIA_IsPasswordPropertyId, false)?)?;
            let is_chosen_beyond = uia.CreateAndCondition(&is_away, &is(UIA_SelectionItemIsSelectedPropertyId, true)?)?;
            let goes_on = uia.CreateAndCondition(&visible, &is(UIA_ScrollVerticallyScrollablePropertyId, true)?)?;
            let request = |scope: TreeScope, properties: &[UIA_PROPERTY_ID], filter: &IUIAutomationCondition| {
                let request = uia.CreateCacheRequest()?;
                request.SetTreeScope(scope)?;
                request.SetTreeFilter(filter)?;
                for property in properties {
                    request.AddProperty(*property)?;
                }
                ComResult::Ok(request)
            };
            let facts = [
                UIA_RuntimeIdPropertyId,
                UIA_ControlTypePropertyId,
                UIA_NamePropertyId,
                UIA_AutomationIdPropertyId,
                UIA_HelpTextPropertyId,
                UIA_FrameworkIdPropertyId,
                UIA_ProcessIdPropertyId,
                UIA_BoundingRectanglePropertyId,
                UIA_IsPasswordPropertyId,
                UIA_IsEnabledPropertyId,
                UIA_IsDialogPropertyId,
                UIA_AriaRolePropertyId,
                UIA_IsInvokePatternAvailablePropertyId,
                UIA_IsTogglePatternAvailablePropertyId,
                UIA_IsSelectionItemPatternAvailablePropertyId,
                UIA_IsExpandCollapsePatternAvailablePropertyId,
                UIA_IsValuePatternAvailablePropertyId,
                UIA_IsRangeValuePatternAvailablePropertyId,
                UIA_IsScrollPatternAvailablePropertyId,
                UIA_IsTextPatternAvailablePropertyId,
                UIA_ToggleToggleStatePropertyId,
                UIA_SelectionItemIsSelectedPropertyId,
                UIA_ExpandCollapseExpandCollapseStatePropertyId,
                UIA_RangeValueValuePropertyId,
            ];
            let with_value: Vec<_> = facts.into_iter().chain([UIA_ValueValuePropertyId]).collect();
            Ok(Self {
                tree: request(TreeScope_Subtree, &facts, &visible)?,
                one: request(TreeScope_Element, &facts, &visible)?,
                values: request(TreeScope_Element, &[UIA_RuntimeIdPropertyId, UIA_ValueValuePropertyId], &visible)?,
                beyond: request(TreeScope_Element, &with_value, &uia.ControlViewCondition()?)?,
                visible,
                is_beyond,
                is_chosen_beyond,
                goes_on,
                has_value,
                uia,
                numbers: HashMap::new(),
                next: last.element,
                slow: HashMap::new(),
                secrets: Secrets { codes: last.codes.iter().cloned().collect(), ..Secrets::default() },
            })
        }
    }

    /// Reads a window. `is_part` says whether what another process draws in it may be read.
    pub fn read(&mut self, window: Hwnd, pid: u32, is_part: &mut dyn FnMut(u32) -> bool) -> Result<Seen, ControlError> {
        if self.numbers.len() > 50_000 {
            self.numbers.clear();
        }
        // SAFETY: plain calls on objects of this thread.
        unsafe {
            let began = Instant::now();
            self.slow.retain(|_, until| *until > began);
            // Thousands of small windows in one come one by one, so that the time can end it.
            let is_slow = self.slow.contains_key(&window) || program::parts_of(window) > MAX_PARTS;
            let whole = match is_slow {
                true => None,
                false => match self.uia.ElementFromHandleBuildCache(window.raw(), &self.tree) {
                    Err(e) if e.code().0 == E_GONE => return Err(why(&e)),
                    Err(_) => {
                        self.slow.insert(window, Instant::now() + STAYS_ODD);
                        None
                    }
                    Ok(root) => {
                        if began.elapsed() > SLOW_READ {
                            self.slow.insert(window, Instant::now() + STAYS_SLOW);
                        }
                        Some(root)
                    }
                },
            };
            let is_deep = whole.is_some();
            let root = match whole {
                Some(root) => root,
                None => self.uia.ElementFromHandleBuildCache(window.raw(), &self.one).map_err(|e| why(&e))?,
            };
            let mut building = Building {
                numbers: &mut self.numbers,
                next: &mut self.next,
                secrets: &mut self.secrets,
                window,
                pid,
                places: HashMap::new(),
                parts: HashMap::new(),
                is_part,
                keys: HashMap::new(),
                seen: Seen {
                    root: Node::default(),
                    elements: HashMap::new(),
                    hidden: Vec::new(),
                    has_foreign: false,
                    is_whole: true,
                    has_values: true,
                    is_dialog: is_dialog(&root),
                    addresses: Vec::new(),
                },
            };
            let mut node = building.node(&root, 0).unwrap_or_default();
            if is_deep {
                building.deep(&root, &mut node, 0);
            } else {
                let walker = self.uia.CreateTreeWalker(&self.visible).map_err(|e| why(&e))?;
                building.apart(&root, &mut node, 0, Instant::now() + SLOW_READ, (&walker, &self.one, &self.tree));
            }
            let Building { keys, mut seen, .. } = building;
            seen.root = node;
            self.fill_values(&root, &keys, !is_deep, &mut seen);
            for number in kept::keep_back(&mut seen.root) {
                seen.cover(number);
            }
            Ok(seen)
        }
    }

    /// The values of the fields, without the password fields, and the text of documents.
    fn fill_values(&self, root: &IUIAutomationElement, keys: &HashMap<Vec<i32>, u32>, one_by_one: bool, seen: &mut Seen) {
        let mut values: HashMap<u32, String> = HashMap::new();
        let with_value = |element: &&Element| element.has.value && !element.is_secret;
        let fields = seen.elements.values().filter(with_value).filter(|element| element.kind.takes_text());
        // SAFETY: plain calls on objects of this thread.
        unsafe {
            if one_by_one {
                seen.has_values = fields.clone().count() <= MAX_SLOW_VALUES;
                let is_line = |element: &&Element| !element.kind.takes_text() && has_told_value(element.kind);
                let lines = seen.elements.values().filter(with_value).filter(is_line);
                for field in fields.chain(lines).take(MAX_SLOW_VALUES) {
                    let value = field
                        .pattern::<IUIAutomationValuePattern>(UIA_ValuePatternId)
                        .and_then(|p| p.CurrentValue().map_err(|e| why(&e)));
                    seen.has_values &= value.is_ok() || !field.kind.takes_text();
                    values.extend(value.ok().map(|value| (field.number, value.to_string())));
                }
            } else if let Ok(found) = root.FindAllBuildCache(TreeScope_Subtree, &self.has_value, &self.values) {
                for at in 0..found.Length().unwrap_or(0) {
                    let Ok(element) = found.GetElement(at) else { continue };
                    let Some(number) = keys.get(&runtime_id(&element)) else { continue };
                    if let Ok(value) = element.GetCachedPropertyValue(UIA_ValueValuePropertyId)
                        && let Ok(value) = BSTR::try_from(&value)
                    {
                        values.insert(*number, value.to_string());
                    }
                }
            } else {
                seen.has_values = false;
            }
        }
        fn addresses(node: &Node, values: &HashMap<u32, String>, out: &mut Vec<(u32, String)>) {
            let value = values.get(&node.number).filter(|_| node.kind == Kind::Document && !node.is_box);
            out.extend(value.map(|value| (node.number, value.clone())));
            node.children.iter().for_each(|child| addresses(child, values, out));
        }
        addresses(&seen.root, &values, &mut seen.addresses);
        let mut documents = MAX_DOCUMENTS;
        let elements = &seen.elements;
        fn miss(node: &mut Node, is_missed: &dyn Fn(u32) -> bool) {
            node.misses_value = has_told_value(node.kind) && node.value.is_none() && is_missed(node.number);
            node.children.iter_mut().for_each(|child| miss(child, is_missed));
        }
        // What the program has and did not tell is not told as if there was nothing.
        miss(&mut seen.root, &|number| elements.get(&number).as_ref().is_some_and(with_value) && !values.contains_key(&number));
        give_values(&mut seen.root, &mut values, &mut |number| {
            let element = elements.get(&number).filter(|element| element.has.text && !element.is_secret && documents > 0)?;
            documents -= 1;
            Some((element.visible_text()?, element.whole_text()))
        });
    }

    /// An agent types something into this element that may be a code.
    pub fn takes_code(&mut self, number: u32) {
        let key = self.numbers.iter().find(|(_, known)| **known == number).map(|(key, _)| key.clone());
        self.secrets.codes.extend(key);
    }

    pub fn codes(&self) -> Vec<Vec<i32>> {
        self.secrets.codes.iter().cloned().collect()
    }

    /// What belongs to a part of a window but is out of sight: the lines of a list that only scrolling shows. `is_part` as in
    /// [`Self::read`]. In a question everything is told as it comes. Outside of one it matters which line a text belongs to, so
    /// there each one comes with the element it stands in.
    pub fn beyond(&self, window: Hwnd, part: &Element, is_question: bool, is_part: &mut dyn FnMut(u32) -> bool) -> Beyond {
        let mut out = Beyond::default();
        // SAFETY: plain calls on objects of this thread.
        unsafe {
            let found = part.com.FindAllBuildCache(TreeScope_Subtree, &self.is_beyond, &self.beyond);
            let count = found.as_ref().ok().and_then(|found| found.Length().ok());
            let (Ok(found), Some(count)) = (found, count) else {
                return Beyond { is_whole: false, misses_chosen: true, ..out };
            };
            if count > MAX_BEYOND {
                // No answer, but no error either: there is none.
                let is_none = part.com.FindFirst(TreeScope_Subtree, &self.is_chosen_beyond).is_err_and(|e| e.code().is_ok());
                return Beyond { is_whole: false, misses_chosen: !is_none, ..out };
            }
            let Some(all) = self.away(window, &found, part.pid, is_part, &mut out.is_whole) else {
                return Beyond { is_whole: false, misses_chosen: true, ..Beyond::default() };
            };
            let is_empty = all.is_empty();
            if !is_empty && self.has_vault(part) {
                return Beyond { is_whole: false, misses_chosen: true, ..Beyond::default() };
            }
            if is_question {
                out.nodes = all.into_iter().map(|away| away.node).collect();
            } else {
                out.is_whole &= self.place(all, &mut out);
            }
            // A list that makes its lines only when they come into sight has none of them, or a few.
            match part.com.FindAllBuildCache(TreeScope_Subtree, &self.goes_on, &self.one) {
                Ok(lists) => {
                    for at in 0..lists.Length().unwrap_or(0) {
                        let Ok(list) = lists.GetElement(at) else { continue };
                        let is_made_late = list.GetCurrentPattern(UIA_ItemContainerPatternId).is_ok();
                        let is_text = facts(list, 0, 0).kind.takes_text();
                        out.is_whole &= is_text || !is_made_late && !is_empty;
                    }
                }
                Err(_) => out.is_whole = false,
            }
        }
        out
    }

    /// The chosen lines out of sight in a part of a window, each with what is in it; None when they are not all known.
    pub fn chosen_beyond(&self, window: Hwnd, part: &Element, is_part: &mut dyn FnMut(u32) -> bool) -> Option<Vec<Node>> {
        // SAFETY: plain calls on objects of this thread.
        unsafe {
            let found = part.com.FindAllBuildCache(TreeScope_Subtree, &self.is_chosen_beyond, &self.beyond);
            let found = match found {
                Ok(found) => found,
                // No answer, but no error either: there is none.
                Err(e) if e.code().is_ok() => return Some(Vec::new()),
                Err(_) => return None,
            };
            let count = found.Length().ok()?;
            if count > MAX_CHOSEN || count > 0 && self.has_vault(part) {
                return None;
            }
            let mut is_whole = true;
            let mut out = Vec::new();
            for away in self.away(window, &found, part.pid, is_part, &mut is_whole)? {
                let cells = away.com.FindAllBuildCache(TreeScope_Children, &self.is_beyond, &self.beyond).ok()?;
                let cells = self.away(window, &cells, part.pid, is_part, &mut is_whole)?;
                out.push(Node { children: cells.into_iter().map(|cell| cell.node).collect(), ..away.node });
            }
            is_whole.then_some(out)
        }
    }

    /// Whether a page of passwords is drawn in a part of a window, in sight or not. An element does not say which page it is
    /// in, so what is out of sight there is not read at all; nor where nobody can tell.
    unsafe fn has_vault(&self, part: &Element) -> bool {
        // SAFETY: the caller is on the thread of the objects.
        unsafe {
            let is_page = VARIANT::from(UIA_DocumentControlTypeId.0);
            let Ok(is_page) = self.uia.CreatePropertyCondition(UIA_ControlTypePropertyId, &is_page) else { return true };
            let pages = match part.com.FindAllBuildCache(TreeScope_Subtree, &is_page, &self.beyond) {
                Ok(pages) => pages,
                // No answer, but no error either: there is none.
                Err(e) => return !e.code().is_ok(),
            };
            let Ok(count) = pages.Length() else { return true };
            let all = (0..count).map(|at| {
                let page = facts(pages.GetElement(at).ok()?, 0, 0);
                let address = page.com.GetCachedPropertyValue(UIA_ValueValuePropertyId).ok();
                let address = address.and_then(|value| BSTR::try_from(&value).ok()).unwrap_or_default().to_string();
                Some(if page.is_box { String::new() } else { address })
            });
            all.into_iter().any(|address| is_vault_or_unknown(address.as_deref()))
        }
    }

    /// Elements out of sight as nodes; None when a page of passwords is among them.
    unsafe fn away(
        &self,
        window: Hwnd,
        found: &IUIAutomationElementArray,
        pid: u32,
        is_part: &mut dyn FnMut(u32) -> bool,
        is_whole: &mut bool,
    ) -> Option<Vec<Away>> {
        let mut out = Vec::new();
        // SAFETY: the caller is on the thread of the objects.
        unsafe {
            for at in 0..found.Length().unwrap_or(0) {
                let Ok(com) = found.GetElement(at) else {
                    *is_whole = false;
                    continue;
                };
                let key = runtime_id(&com);
                let element = facts(com, 0, 0);
                if element.pid != pid && !is_part(element.pid) {
                    *is_whole = false;
                    continue;
                }
                let com = &element.com;
                let value = com.GetCachedPropertyValue(UIA_ValueValuePropertyId).ok();
                let value = value.and_then(|value| BSTR::try_from(&value).ok()).map(|value| value.to_string());
                if element.kind == Kind::Document && !element.is_box {
                    // A page in the page. What is in it cannot be told apart from the rest.
                    if value.is_some_and(|address| is_vault_address(&address)) {
                        return None;
                    }
                    continue;
                }
                let is_password = element.is_secret || self.secrets.has(window, &key, &element);
                let misses_value = value.is_none() && element.has.value && !is_password && has_told_value(element.kind);
                let value = value.filter(|value| !is_password && !value.is_empty() && *value != element.name);
                let mut node = Node {
                    kind: element.kind,
                    name: element.name.clone(),
                    id: element.id.clone(),
                    help: element.help.clone(),
                    value,
                    misses_value,
                    is_box: element.is_box,
                    is_password,
                    is_code: self.secrets.codes.contains(&key),
                    is_on: element.has.toggle.then(|| int(com, UIA_ToggleToggleStatePropertyId) == Some(ToggleState_On.0)),
                    is_selected: element.has.select && flag(com, UIA_SelectionItemIsSelectedPropertyId),
                    ..Node::default()
                };
                if node.is_secret() {
                    node.value = None;
                }
                out.push(Away { key, com: element.com, node });
            }
        }
        Some(out)
    }

    /// Puts elements out of sight into each other as the program has them, and the others under the ones in sight. Whether each
    /// one found its place.
    unsafe fn place(&self, all: Vec<Away>, out: &mut Beyond) -> bool {
        let places: HashMap<Vec<i32>, usize> = all.iter().enumerate().map(|(at, away)| (away.key.clone(), at)).collect();
        let until = Instant::now() + SLOW_READ;
        // SAFETY: the caller is on the thread of the objects.
        let holder = |away: &Away| unsafe {
            let walker = self.uia.ControlViewWalker().ok()?;
            let mut at = walker.GetParentElementBuildCache(&away.com, &self.one).ok()?;
            for _ in 0..MAX_CLIMB {
                let key = runtime_id(&at);
                if let Some(place) = places.get(&key) {
                    return Some(Ok(*place));
                }
                if let Some(number) = self.numbers.get(&key) {
                    return Some(Err(*number));
                }
                at = walker.GetParentElementBuildCache(&at, &self.one).ok()?;
            }
            None
        };
        let holders: Vec<_> = all.iter().map(|away| (Instant::now() < until).then(|| holder(away)).flatten()).collect();
        let is_whole = holders.iter().all(Option::is_some);
        let mut nodes: Vec<Option<Node>> = all.into_iter().map(|away| Some(away.node)).collect();
        // The holder stands before what it holds, so from the end each one is complete when it is put away.
        let mut under = Vec::new();
        for at in (0..nodes.len()).rev() {
            let Some(node) = nodes[at].take() else { continue };
            match holders[at] {
                Some(Ok(place)) if place < at => {
                    if let Some(holder) = &mut nodes[place] {
                        holder.children.insert(0, node);
                    }
                }
                Some(Err(number)) => under.push((number, node)),
                _ => out.nodes.insert(0, node),
            }
        }
        under.reverse();
        out.under = under;
        is_whole
    }

    /// The element as it is this moment.
    pub fn refresh(&self, element: &Element) -> Result<Element, ControlError> {
        // SAFETY: a plain call on an object of this thread.
        let com = unsafe { element.com.BuildUpdatedCache(&self.one) }.map_err(|e| why(&e))?;
        let key = runtime_id(&com);
        let now = facts(com, element.number, element.parent);
        // What was a password field a moment ago is one.
        let is_secret = now.is_secret || element.is_secret || self.secrets.fields.contains(&key);
        Ok(Element { maker: element.maker, is_secret, ..now })
    }
}

/// A page that went away while it was read may have been one of passwords.
fn is_vault_or_unknown(address: Option<&str>) -> bool {
    address.is_none_or(is_vault_address)
}

/// Whether the value of such an element says something. The one of a page is its address, and it is read apart.
fn has_told_value(kind: Kind) -> bool {
    use Kind::*;
    matches!(kind, Field | Choice | Item | Row | TreeItem | Slider | Other)
}

/// An element out of sight.
struct Away {
    key: Vec<i32>,
    com: IUIAutomationElement,
    node: Node,
}

/// Gives every node its value. A document without one, and without children that say what is in it, is read as text; a long
/// one too: Windows tells only the start of its value, and the agent hears where the user is in it. `text` is the part of a
/// document that can be seen, and the whole.
fn give_values(node: &mut Node, values: &mut HashMap<u32, String>, text: &mut dyn FnMut(u32) -> Texts) {
    if node.is_secret() {
        node.value = None;
        return;
    }
    let value = values.remove(&node.number);
    match node.kind {
        // The value of a web page is its address.
        Kind::Document if node.children.iter().any(|child| child.kind != Kind::Scenery) => {}
        Kind::Document => {
            let length = |text: &String| text.chars().count();
            if value.as_ref().is_some_and(|value| !value.is_empty() && length(value) <= MAX_DOCUMENT) {
                node.value = value;
            } else {
                let (seen, whole) = text(node.number).map_or((None, None), |(seen, whole)| (Some(seen), whole));
                node.value = [value, whole].into_iter().flatten().max_by_key(length);
                // Empty and with something to see is a program that does not tell it.
                if node.value.as_ref().is_some_and(String::is_empty) && seen.as_ref().is_some_and(|seen| !seen.trim().is_empty())
                {
                    node.value = None;
                }
                node.visible = seen.filter(|_| node.value.as_ref().is_none_or(|value| length(value) > MAX_DOCUMENT));
            }
        }
        kind if has_told_value(kind) => {
            node.value = value.or(node.value.take());
        }
        _ => {}
    }
    for child in &mut node.children {
        give_values(child, values, text);
    }
}

impl Building<'_> {
    /// A node without its children; None for a part of another program.
    fn node(&mut self, element: &IUIAutomationElement, parent: u32) -> Option<Node> {
        let mut key = runtime_id(element);
        let mut element = facts(element.clone(), 0, parent);
        // An item of a classic list does not always say that it is one.
        if element.maker == Maker::Unknown {
            element.maker = self.seen.elements.get(&parent).map_or(Maker::Unknown, |parent| parent.maker);
        }
        if key.is_empty() {
            let count = self.places.entry((parent, element.kind, element.name.clone())).or_insert(0);
            *count += 1;
            let mut hash = std::hash::DefaultHasher::new();
            (element.kind, &element.name).hash(&mut hash);
            let hash = hash.finish();
            // No program gives a number that begins like this.
            key = vec![i32::MIN, parent as i32, hash as i32, (hash >> 32) as i32, *count];
        }
        let number = *self.numbers.entry(key.clone()).or_insert_with(|| {
            *self.next += 1;
            *self.next
        });
        element.number = number;
        // Only what Windows itself calls a password field: a name is looked at anew each time.
        if flag(&element.com, UIA_IsPasswordPropertyId) {
            self.secrets.remember(self.window, &key, &element.name);
        }
        let was_password = self.secrets.has(self.window, &key, &element);
        element.is_secret |= was_password;
        if element.pid != self.pid {
            let is_part = *self.parts.entry(element.pid).or_insert_with(|| (self.is_part)(element.pid));
            if !is_part {
                self.seen.has_foreign = true;
                self.hide(element.rect);
                return None;
            }
        }
        let is_code = self.secrets.codes.contains(&key);
        if element.is_secret || is_code {
            self.hide(element.rect);
        }
        self.keys.insert(key, number);
        // SAFETY: plain calls on an object of this thread.
        let com = &element.com;
        let node = Node {
            number,
            kind: element.kind,
            name: element.name.clone(),
            id: element.id.clone(),
            help: element.help.clone(),
            is_classic: matches!(element.maker, Maker::Classic | Maker::Forms),
            value: element.has.range.then(|| range_value(com)).flatten(),
            misses_value: false,
            visible: None,
            is_box: element.is_box,
            is_password: was_password,
            is_kept: false,
            is_code,
            is_enabled: element.is_enabled,
            is_on: element.has.toggle.then(|| int(com, UIA_ToggleToggleStatePropertyId) == Some(ToggleState_On.0)),
            is_selected: element.has.select && flag(com, UIA_SelectionItemIsSelectedPropertyId),
            is_open: element.is_open,
            is_dialog: is_dialog(com),
            children: Vec::new(),
        };
        self.seen.elements.insert(number, element);
        Some(node)
    }

    fn hide(&mut self, rect: Rect) {
        // Without a place it cannot be painted over, so there is no picture at all.
        if rect.is_empty() {
            self.seen.is_whole = false;
        } else {
            self.seen.hidden.push(rect);
        }
    }

    fn is_full(&mut self) -> bool {
        let is_full = self.seen.elements.len() >= MAX_ELEMENTS;
        if is_full {
            self.seen.is_whole = false;
        }
        is_full
    }

    /// The children that came with the one call.
    fn deep(&mut self, element: &IUIAutomationElement, node: &mut Node, nesting: usize) {
        if node.is_password {
            return;
        }
        // SAFETY: plain calls on objects of this thread.
        let children = match unsafe { element.GetCachedChildren() } {
            Ok(children) => children,
            Err(error) => {
                // No children is no error, only nothing.
                self.seen.is_whole &= error.code().is_ok();
                return;
            }
        };
        if nesting >= MAX_NESTING {
            self.seen.is_whole = false;
            return;
        }
        let Ok(count) = (unsafe { children.Length() }) else {
            self.seen.is_whole = false;
            return;
        };
        for at in 0..count {
            if self.is_full() {
                return;
            }
            let Ok(child) = (unsafe { children.GetElement(at) }) else {
                self.seen.is_whole = false;
                continue;
            };
            if let Some(mut inner) = self.node(&child, node.number) {
                self.deep(&child, &mut inner, nesting + 1);
                node.children.push(inner);
            }
        }
    }

    /// Part by part, as far as the time goes: for a window that does not give everything at once.
    fn apart(
        &mut self,
        element: &IUIAutomationElement,
        node: &mut Node,
        nesting: usize,
        until: Instant,
        how: (&IUIAutomationTreeWalker, &IUIAutomationCacheRequest, &IUIAutomationCacheRequest),
    ) {
        let (walker, one, tree) = how;
        // SAFETY: plain calls on objects of this thread.
        let mut next = unsafe { walker.GetFirstChildElementBuildCache(element, one) };
        // The last one has no error, only nothing behind it.
        while let Ok(child) = next {
            if Instant::now() > until || nesting >= MAX_NESTING {
                self.seen.is_whole = false;
            }
            if self.is_full() || !self.seen.is_whole {
                return;
            }
            if let Some(mut inner) = self.node(&child, node.number) {
                // The list of an open classic choice contains itself without an end. It is a window of its own, read apart.
                let is_endless = inner.kind == Kind::Choice
                    && inner.is_open == Some(true)
                    && self.seen.elements.get(&inner.number).is_some_and(|e| matches!(e.maker, Maker::Classic | Maker::Forms));
                if !inner.is_password && !is_endless {
                    match unsafe { child.BuildUpdatedCache(tree) } {
                        Ok(whole) => self.deep(&whole, &mut inner, nesting + 1),
                        Err(_) => self.apart(&child, &mut inner, nesting + 1, until, how),
                    }
                }
                node.children.push(inner);
            }
            next = unsafe { walker.GetNextSiblingElementBuildCache(&child, one) };
        }
        if next.is_err_and(|e| e.code().is_err()) {
            self.seen.is_whole = false;
        }
    }
}

impl Element {
    /// Whether it is still the one the agent read about. A field may have another text by now, a button no other name.
    pub fn is_same(&self, now: &Self) -> bool {
        let is_named = self.name == now.name && self.help == now.help || self.kind.takes_text();
        self.kind == now.kind && self.pid == now.pid && self.id == now.id && is_named
    }

    pub fn press(&self, press: Press) -> Result<(), ControlError> {
        // SAFETY: plain calls on an object of this thread.
        unsafe {
            let pressed = match press {
                Press::Invoke => self.pattern::<IUIAutomationInvokePattern>(UIA_InvokePatternId)?.Invoke(),
                Press::Toggle => self.pattern::<IUIAutomationTogglePattern>(UIA_TogglePatternId)?.Toggle(),
                Press::Select => self.pattern::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)?.Select(),
                Press::Expand => self.pattern::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)?.Expand(),
                Press::Collapse => self.pattern::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)?.Collapse(),
            };
            acted(pressed)
        }
    }

    /// What stands in a field that takes text now; None for one that takes only a number.
    pub fn value(&self) -> Result<Option<String>, ControlError> {
        if !self.has.value {
            return if self.has.range { Ok(None) } else { Err(ControlError::NotFromHere) };
        }
        // SAFETY: plain calls on an object of this thread.
        unsafe {
            let field = self.pattern::<IUIAutomationValuePattern>(UIA_ValuePatternId)?;
            if field.CurrentIsReadOnly().map_err(|e| why(&e))?.as_bool() {
                return Err(ControlError::ReadOnly);
            }
            Ok(Some(field.CurrentValue().map_err(|e| why(&e))?.to_string()))
        }
    }

    /// Whether more than the letters stand in the field, so that a new value would lose something for good: several lines,
    /// which are a text somebody wrote, a very long one, or a format.
    pub fn is_written_in(&self, value: &str, node: &Node) -> bool {
        let rich = [Kind::Link, Kind::Image, Kind::List, Kind::Table, Kind::Header];
        !value.is_empty()
            && (self.kind == Kind::Document
                || value.chars().nth(MAX_LINE).is_some()
                || value.trim_end().contains(['\n', '\r', '\u{b}', '\u{2028}'])
                || node.children.iter().any(|child| rich.contains(&child.kind))
                || self.has_format())
    }

    /// Whether parts of the text look different from others.
    fn has_format(&self) -> bool {
        let looks = [
            UIA_FontWeightAttributeId,
            UIA_IsItalicAttributeId,
            UIA_UnderlineStyleAttributeId,
            UIA_FontSizeAttributeId,
            UIA_ForegroundColorAttributeId,
        ];
        if !self.has.text {
            return false;
        }
        // SAFETY: plain calls on objects of this thread.
        unsafe {
            let range =
                self.pattern::<IUIAutomationTextPattern>(UIA_TextPatternId).and_then(|p| p.DocumentRange().map_err(|e| why(&e)));
            // The value for "not the same everywhere" is an object, every other one a number or nothing.
            range.is_ok_and(|range| {
                looks
                    .iter()
                    .any(|look| range.GetAttributeValue(*look).is_ok_and(|value| value.Anonymous.Anonymous.vt.0 == VT_UNKNOWN.0))
            })
        }
    }

    /// Puts `text` in the field: in place of what is there, or at the end of `before`, which has to stand there still.
    pub fn type_text(&self, text: &str, before: Option<&str>) -> Result<(), ControlError> {
        // SAFETY: plain calls on an object of this thread.
        unsafe {
            if self.has.value {
                let field = self.pattern::<IUIAutomationValuePattern>(UIA_ValuePatternId)?;
                let whole = BSTR::from(format!("{}{text}", before.unwrap_or_default()));
                // The user goes on working meanwhile: what came in since would be lost.
                if let Some(before) = before
                    && field.CurrentValue().map_err(|e| why(&e))? != before
                {
                    return Err(ControlError::Changed);
                }
                return acted(field.SetValue(&whole));
            }
            if self.has.range {
                let number: f64 = text
                    .trim()
                    .replace(',', ".")
                    .parse()
                    .map_err(|_| ControlError::BadInput { what: "this element takes a number".into() })?;
                let range = self.pattern::<IUIAutomationRangeValuePattern>(UIA_RangeValuePatternId)?;
                let ends = (range.CurrentMinimum().map_err(|e| why(&e))?, range.CurrentMaximum().map_err(|e| why(&e))?);
                if !(ends.0..=ends.1).contains(&number) {
                    return Err(ControlError::BadInput { what: format!("the number is between {} and {}", ends.0, ends.1) });
                }
                return acted(range.SetValue(number));
            }
        }
        Err(ControlError::NotFromHere)
    }

    /// Scrolls by pages. The place in percent when it is known; None when this element does not scroll that way.
    pub fn scroll(&self, direction: Direction, pages: u32) -> Result<Option<f64>, ControlError> {
        // SAFETY: plain calls on an object of this thread.
        unsafe {
            let pattern = self.pattern::<IUIAutomationScrollPattern>(UIA_ScrollPatternId)?;
            let is_upright = matches!(direction, Direction::Up | Direction::Down);
            let can = if is_upright { pattern.CurrentVerticallyScrollable() } else { pattern.CurrentHorizontallyScrollable() };
            if !can.map_err(|e| why(&e))?.as_bool() {
                return Ok(None);
            }
            let amount = if matches!(direction, Direction::Down | Direction::Right) {
                ScrollAmount_LargeIncrement
            } else {
                ScrollAmount_LargeDecrement
            };
            let (across, upright) = if is_upright { (ScrollAmount_NoAmount, amount) } else { (amount, ScrollAmount_NoAmount) };
            for _ in 0..pages {
                pattern.Scroll(across, upright).map_err(|e| why(&e))?;
            }
            let at = if is_upright { pattern.CurrentVerticalScrollPercent() } else { pattern.CurrentHorizontalScrollPercent() };
            Ok(Some(at.unwrap_or(-1.0)))
        }
    }

    /// The whole of a document, as far as it is searched.
    fn whole_text(&self) -> Option<String> {
        let most = i32::try_from(MAX_SEARCHED + 1).unwrap_or(i32::MAX);
        // SAFETY: plain calls on an object of this thread.
        unsafe {
            let pattern = self.pattern::<IUIAutomationTextPattern>(UIA_TextPatternId).ok()?;
            pattern.DocumentRange().ok()?.GetText(most).ok().map(|text| text.to_string())
        }
    }

    /// The part of a document that can be seen.
    fn visible_text(&self) -> Option<String> {
        let most = i32::try_from(MAX_DOCUMENT * 2).unwrap_or(i32::MAX);
        // SAFETY: plain calls on an object of this thread.
        unsafe {
            let pattern = self.pattern::<IUIAutomationTextPattern>(UIA_TextPatternId).ok()?;
            let ranges = pattern.GetVisibleRanges().ok()?;
            let mut text = String::new();
            for at in 0..ranges.Length().ok()?.min(200) {
                text.push_str(&ranges.GetElement(at).ok()?.GetText(most).ok()?.to_string());
                text.push('\n');
                if text.chars().count() > MAX_DOCUMENT {
                    break;
                }
            }
            if text.trim().is_empty() {
                pattern.DocumentRange().ok()?.GetText(most).ok().map(|t| t.to_string())
            } else {
                Some(text)
            }
        }
    }

    unsafe fn pattern<T: Interface>(&self, id: UIA_PATTERN_ID) -> Result<T, ControlError> {
        // SAFETY: the caller is on the thread of the object.
        unsafe { self.com.GetCurrentPatternAs(id) }.map_err(|e| why(&e))
    }
}

/// What is known about an element without its place in the window.
fn facts(com: IUIAutomationElement, number: u32, parent: u32) -> Element {
    // SAFETY: cached properties, read on the thread of the object.
    let (kind, name, id, help, pid, rect) = unsafe {
        (
            kind_with_role(kind_of(com.CachedControlType().unwrap_or_default()), &role_of(&com)),
            com.CachedName().unwrap_or_default().to_string(),
            com.CachedAutomationId().unwrap_or_default().to_string(),
            com.CachedHelpText().unwrap_or_default().to_string(),
            com.CachedProcessId().unwrap_or(0) as u32,
            com.CachedBoundingRectangle().map(Rect::from).unwrap_or_default(),
        )
    };
    let has = Patterns {
        invoke: flag(&com, UIA_IsInvokePatternAvailablePropertyId),
        toggle: flag(&com, UIA_IsTogglePatternAvailablePropertyId),
        select: flag(&com, UIA_IsSelectionItemPatternAvailablePropertyId),
        expand: flag(&com, UIA_IsExpandCollapsePatternAvailablePropertyId),
        value: flag(&com, UIA_IsValuePatternAvailablePropertyId),
        range: flag(&com, UIA_IsRangeValuePatternAvailablePropertyId),
        scroll: flag(&com, UIA_IsScrollPatternAvailablePropertyId),
        text: flag(&com, UIA_IsTextPatternAvailablePropertyId),
    };
    let state = has.expand.then(|| int(&com, UIA_ExpandCollapseExpandCollapseStatePropertyId)).flatten();
    let is_open =
        state.filter(|state| *state != ExpandCollapseState_LeafNode.0).map(|state| state != ExpandCollapseState_Collapsed.0);
    let has = Patterns { expand: is_open.is_some(), ..has };
    let is_password = flag(&com, UIA_IsPasswordPropertyId);
    let is_enabled = flag(&com, UIA_IsEnabledPropertyId);
    // SAFETY: a cached property, read on the thread of the object.
    let framework = unsafe { com.CachedFrameworkId() }.unwrap_or_default().to_string();
    let maker = match framework.as_str() {
        "Win32" => Maker::Classic,
        "WinForm" => Maker::Forms,
        "" => Maker::Unknown,
        _ => Maker::Other,
    };
    // A field with several lines is a document to Windows. Browsers name other makers for their pages.
    let is_box = kind == Kind::Document && has.value && matches!(framework.as_str(), "Win32" | "WinForm" | "WPF" | "XAML");
    let probe = Node { kind, is_password, is_box, name: name.clone(), id: id.clone(), ..Node::default() };
    Element {
        is_secret: probe.is_secret(),
        is_box,
        maker,
        com,
        number,
        parent,
        kind,
        name,
        id,
        help,
        pid,
        rect,
        is_enabled,
        is_open,
        has,
    }
}

fn property(element: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> Option<VARIANT> {
    // SAFETY: a cached property, read on the thread of the object.
    unsafe { element.GetCachedPropertyValue(id) }.ok()
}

fn flag(element: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> bool {
    property(element, id).and_then(|value| bool::try_from(&value).ok()).unwrap_or(false)
}

/// Whether an element is a question or another window drawn inside of this one. Not every browser says it to Windows, but all
/// give the role the page has for it.
fn is_dialog(element: &IUIAutomationElement) -> bool {
    flag(element, UIA_IsDialogPropertyId) || is_dialog_role(&role_of(element))
}

/// The role a page gives an element.
fn role_of(element: &IUIAutomationElement) -> String {
    let role = property(element, UIA_AriaRolePropertyId).and_then(|role| BSTR::try_from(&role).ok());
    role.unwrap_or_default().to_string()
}

/// A browser calls the head of a column a cell like the others, and only its role says what it is.
fn kind_with_role(kind: Kind, role: &str) -> Kind {
    let is_head = role.split_whitespace().any(|role| role.eq_ignore_ascii_case("columnheader"));
    if kind == Kind::Row && is_head { Kind::Header } else { kind }
}

fn is_dialog_role(role: &str) -> bool {
    role.split_whitespace().any(|role| ["dialog", "alertdialog"].iter().any(|dialog| role.eq_ignore_ascii_case(dialog)))
}

fn int(element: &IUIAutomationElement, id: UIA_PROPERTY_ID) -> Option<i32> {
    property(element, id).and_then(|value| i32::try_from(&value).ok())
}

fn range_value(element: &IUIAutomationElement) -> Option<String> {
    let value = f64::try_from(&property(element, UIA_RangeValueValuePropertyId)?).ok()?;
    Some(format!("{}", (value * 100.0).round() / 100.0))
}

/// What tells an element from all others as long as it lives; empty when it does not say.
fn runtime_id(element: &IUIAutomationElement) -> Vec<i32> {
    let Some(value) = property(element, UIA_RuntimeIdPropertyId) else { return Vec::new() };
    // SAFETY: the kind is checked before the array is read, and the array lives as long as `value`.
    unsafe {
        let inner = &value.Anonymous.Anonymous;
        if inner.vt.0 != VT_ARRAY.0 | VT_I4.0 || inner.Anonymous.parray.is_null() {
            return Vec::new();
        }
        let array = inner.Anonymous.parray;
        let (Ok(low), Ok(high)) = (SafeArrayGetLBound(array, 1), SafeArrayGetUBound(array, 1)) else { return Vec::new() };
        let mut data = std::ptr::null_mut();
        if high < low || SafeArrayAccessData(array, &mut data).is_err() {
            return Vec::new();
        }
        let numbers = std::slice::from_raw_parts(data.cast::<i32>(), (high - low + 1) as usize).to_vec();
        let _ = SafeArrayUnaccessData(array);
        numbers
    }
}

fn kind_of(id: UIA_CONTROLTYPE_ID) -> Kind {
    #[allow(non_upper_case_globals)]
    match id {
        UIA_ButtonControlTypeId | UIA_SplitButtonControlTypeId => Kind::Button,
        UIA_CheckBoxControlTypeId => Kind::CheckBox,
        UIA_ComboBoxControlTypeId => Kind::Choice,
        UIA_DocumentControlTypeId => Kind::Document,
        UIA_EditControlTypeId | UIA_SpinnerControlTypeId => Kind::Field,
        UIA_GroupControlTypeId => Kind::Group,
        UIA_HeaderControlTypeId | UIA_HeaderItemControlTypeId => Kind::Header,
        UIA_ImageControlTypeId => Kind::Image,
        UIA_ListItemControlTypeId => Kind::Item,
        UIA_HyperlinkControlTypeId => Kind::Link,
        UIA_ListControlTypeId | UIA_TabControlTypeId => Kind::List,
        UIA_MenuControlTypeId | UIA_MenuBarControlTypeId => Kind::Menu,
        UIA_MenuItemControlTypeId => Kind::MenuItem,
        UIA_ProgressBarControlTypeId => Kind::Progress,
        UIA_RadioButtonControlTypeId => Kind::Radio,
        UIA_DataItemControlTypeId => Kind::Row,
        UIA_ScrollBarControlTypeId | UIA_SeparatorControlTypeId | UIA_ThumbControlTypeId => Kind::Scenery,
        UIA_SliderControlTypeId => Kind::Slider,
        UIA_TabItemControlTypeId => Kind::Tab,
        UIA_DataGridControlTypeId | UIA_TableControlTypeId => Kind::Table,
        UIA_TextControlTypeId | UIA_ToolTipControlTypeId => Kind::Text,
        UIA_TitleBarControlTypeId => Kind::TitleBar,
        UIA_ToolBarControlTypeId | UIA_StatusBarControlTypeId => Kind::Toolbar,
        UIA_TreeControlTypeId => Kind::Tree,
        UIA_TreeItemControlTypeId => Kind::TreeItem,
        UIA_WindowControlTypeId => Kind::Window,
        _ => Kind::Other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn what_a_press_does() {
        let all = Patterns { invoke: true, toggle: true, select: true, expand: true, ..Patterns::default() };
        let of = |kind, has, double| press_of(kind, has, Maker::Other, Some(false), double);
        assert_eq!(of(Kind::Button, all, false), Some(Press::Invoke));
        assert_eq!(of(Kind::CheckBox, all, false), Some(Press::Toggle));
        assert_eq!(of(Kind::Item, all, false), Some(Press::Select));
        assert_eq!(of(Kind::Item, all, true), Some(Press::Invoke));
        assert_eq!(of(Kind::MenuItem, all, false), Some(Press::Expand));
        assert_eq!(press_of(Kind::Choice, all, Maker::Classic, Some(true), false), Some(Press::Collapse));
        assert_eq!(of(Kind::TreeItem, Patterns { invoke: false, ..all }, true), Some(Press::Expand));
        // A canvas, or a plain text: nothing works from behind.
        assert_eq!(of(Kind::Other, Patterns::default(), false), None);
        assert_eq!(of(Kind::Field, Patterns { value: true, text: true, ..Patterns::default() }, false), None);
    }

    #[test]
    fn a_store_of_passwords_inside_of_a_page_is_taken_out() {
        let node = |number, kind, children| Node { number, kind, children, ..Node::default() };
        let inner = node(3, Kind::Document, vec![node(4, Kind::Text, vec![])]);
        let root = node(1, Kind::Window, vec![node(2, Kind::Document, vec![inner, node(5, Kind::Text, vec![])])]);
        let of = |addresses: [&str; 2]| Seen {
            root: root.clone(),
            elements: HashMap::new(),
            hidden: Vec::new(),
            has_foreign: false,
            is_whole: true,
            has_values: true,
            is_dialog: false,
            addresses: vec![(2, addresses[0].into()), (3, addresses[1].into())],
        };
        let mut page = of(["https://example.org/", "chrome-extension://abc/menu.html"]);
        assert!(!page.shows_vault());
        page.hide_inner_vaults();
        let left: Vec<u32> = page.root.children[0].children.iter().map(|child| child.number).collect();
        // Nobody knows its place here, so there is no picture either.
        assert!(left == [5] && page.has_foreign && !page.is_whole);
        let mut page = of(["https://example.org/", "https://example.org/ad"]);
        page.hide_inner_vaults();
        assert!(page.root == root && !page.has_foreign);
        assert!(of(["chrome://password-manager/passwords", ""]).shows_vault());
    }

    #[test]
    fn what_is_out_of_sight_in_a_page_of_passwords_is_not_read() {
        let is = is_vault_or_unknown;
        assert!(is(Some("chrome-extension://abc/menu.html")) && is(Some("chrome://password-manager/passwords")) && is(None));
        assert!(!is(Some("https://example.org/")) && !is(Some("")));
    }

    #[test]
    fn a_page_says_what_is_the_head_of_a_column() {
        assert_eq!(kind_with_role(Kind::Row, "columnheader"), Kind::Header);
        assert_eq!(kind_with_role(Kind::Row, "gridcell"), Kind::Row);
        assert_eq!(kind_with_role(Kind::Button, "columnheader"), Kind::Button);
    }

    #[test]
    fn a_page_says_what_is_a_question() {
        assert!(is_dialog_role("dialog") && is_dialog_role("AlertDialog") && is_dialog_role("none dialog"));
        assert!(!is_dialog_role("") && !is_dialog_role("button") && !is_dialog_role("log"));
    }

    #[test]
    fn what_windows_would_do_with_the_mouse_is_left_alone() {
        let item = Patterns { invoke: true, select: true, ..Patterns::default() };
        let menu = Patterns { expand: true, ..Patterns::default() };
        for maker in [Maker::Classic, Maker::Forms] {
            assert_eq!(press_of(Kind::Item, item, maker, None, true), None);
            assert_eq!(press_of(Kind::Item, item, maker, None, false), Some(Press::Select));
        }
        assert_eq!(press_of(Kind::MenuItem, menu, Maker::Classic, Some(false), false), None);
        assert_eq!(press_of(Kind::MenuItem, menu, Maker::Forms, Some(false), false), Some(Press::Expand));
        // A button of a classic toolbar says it is a menu item, and takes a message.
        assert_eq!(press_of(Kind::MenuItem, item, Maker::Classic, None, false), Some(Press::Invoke));
    }
}
