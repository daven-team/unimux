//! A window through UI Automation: read with few calls, used without the mouse, the keyboard or the focus.

use std::collections::HashMap;
use std::hash::{Hash, Hasher};
use std::time::{Duration, Instant};

use windows::Win32::System::Com::{CLSCTX_INPROC_SERVER, CoCreateInstance};
use windows::Win32::System::Ole::{SafeArrayAccessData, SafeArrayGetLBound, SafeArrayGetUBound, SafeArrayUnaccessData};
use windows::Win32::System::Variant::{VARIANT, VT_ARRAY, VT_I4};
use windows::Win32::UI::Accessibility::*;
use windows::core::{BSTR, Interface, Result as ComResult};

use super::{Hwnd, Rect, program};
use crate::model::{ControlError, Direction, MAX_DOCUMENT, MAX_ELEMENTS};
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
/// Documents read for one look.
const MAX_DOCUMENTS: usize = 3;

const E_NOT_ENABLED: i32 = UIA_E_ELEMENTNOTENABLED as i32;
const E_GONE: i32 = UIA_E_ELEMENTNOTAVAILABLE as i32;
const E_TIMEOUT: i32 = UIA_E_TIMEOUT as i32;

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
    pub is_dialog: bool,
}

pub struct Reader {
    uia: IUIAutomation,
    /// Everything visible below an element, in one call.
    tree: IUIAutomationCacheRequest,
    one: IUIAutomationCacheRequest,
    values: IUIAutomationCacheRequest,
    visible: IUIAutomationCondition,
    has_value: IUIAutomationCondition,
    numbers: HashMap<Vec<i32>, u32>,
    next: u32,
    /// Windows that did not give everything at once, and until when they are not asked for it again.
    slow: HashMap<Hwnd, Instant>,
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

pub fn is_timeout(error: &windows::core::Error) -> bool {
    error.code().0 == E_TIMEOUT
}

/// Numbers of elements that do not say what tells them from others (the entries of a menu): by their place.
type Places = HashMap<(u32, Kind, String), i32>;

struct Building<'a> {
    numbers: &'a mut HashMap<Vec<i32>, u32>,
    next: &'a mut u32,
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
    pub fn new() -> ComResult<Self> {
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
            let request = |scope: TreeScope, properties: &[UIA_PROPERTY_ID]| {
                let request = uia.CreateCacheRequest()?;
                request.SetTreeScope(scope)?;
                request.SetTreeFilter(&visible)?;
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
            Ok(Self {
                tree: request(TreeScope_Subtree, &facts)?,
                one: request(TreeScope_Element, &facts)?,
                values: request(TreeScope_Element, &[UIA_RuntimeIdPropertyId, UIA_ValueValuePropertyId])?,
                visible,
                has_value,
                uia,
                numbers: HashMap::new(),
                next: 1,
                slow: HashMap::new(),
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
                    is_dialog: flag(&root, UIA_IsDialogPropertyId),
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
            Ok(seen)
        }
    }

    /// The values of the fields, without the password fields, and the text of documents.
    fn fill_values(&self, root: &IUIAutomationElement, keys: &HashMap<Vec<i32>, u32>, one_by_one: bool, seen: &mut Seen) {
        let mut values: HashMap<u32, String> = HashMap::new();
        let fields =
            seen.elements.values().filter(|element| element.kind.takes_text() && element.has.value && !element.is_secret);
        // SAFETY: plain calls on objects of this thread.
        unsafe {
            if one_by_one {
                for field in fields.take(MAX_SLOW_VALUES) {
                    let value = field.pattern::<IUIAutomationValuePattern>(UIA_ValuePatternId).and_then(|p| p.CurrentValue());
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
            }
        }
        let mut documents = MAX_DOCUMENTS;
        let elements = &seen.elements;
        give_values(&mut seen.root, &mut values, &mut |number| {
            let element = elements.get(&number).filter(|element| element.has.text && !element.is_secret && documents > 0)?;
            documents -= 1;
            element.visible_text()
        });
    }

    /// The element as it is this moment.
    pub fn refresh(&self, element: &Element) -> Result<Element, ControlError> {
        // SAFETY: a plain call on an object of this thread.
        let com = unsafe { element.com.BuildUpdatedCache(&self.one) }.map_err(|e| why(&e))?;
        Ok(Element { maker: element.maker, ..facts(com, element.number, element.parent) })
    }
}

/// Gives every node its value. A document without one, and without children that say what is in it, is read as text.
fn give_values(node: &mut Node, values: &mut HashMap<u32, String>, text: &mut dyn FnMut(u32) -> Option<String>) {
    if node.is_secret() {
        node.value = None;
        return;
    }
    let value = values.remove(&node.number);
    match node.kind {
        // The value of a web page is its address.
        Kind::Document if node.children.iter().any(|child| child.kind != Kind::Scenery) => {}
        Kind::Document => node.value = value.filter(|value| !value.is_empty()).or_else(|| text(node.number)),
        Kind::Field | Kind::Choice | Kind::Item | Kind::Row | Kind::TreeItem | Kind::Slider | Kind::Other => {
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
        if element.pid != self.pid {
            let is_part = *self.parts.entry(element.pid).or_insert_with(|| (self.is_part)(element.pid));
            if !is_part {
                self.seen.has_foreign = true;
                self.hide(element.rect);
                return None;
            }
        }
        if element.is_secret {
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
            value: element.has.range.then(|| range_value(com)).flatten(),
            is_password: flag(com, UIA_IsPasswordPropertyId),
            is_enabled: element.is_enabled,
            is_on: element.has.toggle.then(|| int(com, UIA_ToggleToggleStatePropertyId) == Some(ToggleState_On.0)),
            is_selected: element.has.select && flag(com, UIA_SelectionItemIsSelectedPropertyId),
            is_open: element.is_open,
            is_dialog: flag(com, UIA_IsDialogPropertyId),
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
        let Ok(children) = (unsafe { element.GetCachedChildren() }) else { return };
        if nesting >= MAX_NESTING {
            self.seen.is_whole = false;
            return;
        }
        for at in 0..unsafe { children.Length() }.unwrap_or(0) {
            if self.is_full() {
                return;
            }
            let Ok(child) = (unsafe { children.GetElement(at) }) else { continue };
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
        self.kind == now.kind && self.pid == now.pid && (self.name == now.name || self.kind.takes_text())
    }

    pub fn press(&self, press: Press) -> ComResult<()> {
        // SAFETY: plain calls on an object of this thread.
        unsafe {
            match press {
                Press::Invoke => self.pattern::<IUIAutomationInvokePattern>(UIA_InvokePatternId)?.Invoke(),
                Press::Toggle => self.pattern::<IUIAutomationTogglePattern>(UIA_TogglePatternId)?.Toggle(),
                Press::Select => self.pattern::<IUIAutomationSelectionItemPattern>(UIA_SelectionItemPatternId)?.Select(),
                Press::Expand => self.pattern::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)?.Expand(),
                Press::Collapse => self.pattern::<IUIAutomationExpandCollapsePattern>(UIA_ExpandCollapsePatternId)?.Collapse(),
            }
        }
    }

    /// Puts `text` in the field, at the end of what is there or in place of it.
    pub fn type_text(&self, text: &str, replace: bool) -> Result<(), ControlError> {
        let done = |result: ComResult<()>| match result {
            Err(e) if !is_timeout(&e) => Err(why(&e)),
            _ => Ok(()),
        };
        // SAFETY: plain calls on an object of this thread.
        unsafe {
            if self.has.value {
                let field = self.pattern::<IUIAutomationValuePattern>(UIA_ValuePatternId).map_err(|e| why(&e))?;
                if field.CurrentIsReadOnly().map_err(|e| why(&e))?.as_bool() {
                    return Err(ControlError::ReadOnly);
                }
                let before = if replace { String::new() } else { field.CurrentValue().map_err(|e| why(&e))?.to_string() };
                return done(field.SetValue(&BSTR::from(format!("{before}{text}"))));
            }
            if self.has.range {
                let number: f64 = text
                    .trim()
                    .replace(',', ".")
                    .parse()
                    .map_err(|_| ControlError::BadInput { what: "this element takes a number".into() })?;
                let range = self.pattern::<IUIAutomationRangeValuePattern>(UIA_RangeValuePatternId).map_err(|e| why(&e))?;
                let ends = (range.CurrentMinimum().map_err(|e| why(&e))?, range.CurrentMaximum().map_err(|e| why(&e))?);
                if !(ends.0..=ends.1).contains(&number) {
                    return Err(ControlError::BadInput { what: format!("the number is between {} and {}", ends.0, ends.1) });
                }
                return done(range.SetValue(number));
            }
        }
        Err(ControlError::NotFromHere)
    }

    /// Scrolls by pages. The place in percent when it is known; None when this element does not scroll that way.
    pub fn scroll(&self, direction: Direction, pages: u32) -> Result<Option<f64>, ControlError> {
        // SAFETY: plain calls on an object of this thread.
        unsafe {
            let pattern = self.pattern::<IUIAutomationScrollPattern>(UIA_ScrollPatternId).map_err(|e| why(&e))?;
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

    unsafe fn pattern<T: Interface>(&self, id: UIA_PATTERN_ID) -> ComResult<T> {
        // SAFETY: the caller is on the thread of the object.
        unsafe { self.com.GetCurrentPatternAs(id) }
    }
}

/// What is known about an element without its place in the window.
fn facts(com: IUIAutomationElement, number: u32, parent: u32) -> Element {
    // SAFETY: cached properties, read on the thread of the object.
    let (kind, name, id, help, pid, rect) = unsafe {
        (
            kind_of(com.CachedControlType().unwrap_or_default()),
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
    let probe = Node { kind, is_password, name: name.clone(), id: id.clone(), ..Node::default() };
    // SAFETY: a cached property, read on the thread of the object.
    let maker = match unsafe { com.CachedFrameworkId() }.unwrap_or_default().to_string().as_str() {
        "Win32" => Maker::Classic,
        "WinForm" => Maker::Forms,
        "" => Maker::Unknown,
        _ => Maker::Other,
    };
    Element {
        is_secret: probe.is_secret(),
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
