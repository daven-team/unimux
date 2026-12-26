//! The dock and the island for a screen reader (UI Automation). A page without a window of the browser is not in the tree of
//! our window: WebView2's own provider for such pages stays empty. So the window tells what it shows itself, in the words of
//! its view, and pressing something there says to Rust what the page would have said.

#![allow(non_upper_case_globals, reason = "the constants of the system in patterns")]

use serde_json::{Value, json};
use windows::Win32::Foundation::{HWND, RECT};
use windows::Win32::System::Com::SAFEARRAY;
use windows::Win32::System::Ole::{SafeArrayCreateVector, SafeArrayPutElement};
use windows::Win32::System::Variant::{VARIANT, VT_I4};
use windows::Win32::UI::Accessibility::*;
use windows::Win32::UI::WindowsAndMessaging::GetWindowRect;
use windows::core::{BSTR, Error, IUnknown, Result, implement};
use windows_core::IUnknownImpl;

use super::life::Kind;
use super::view::{CardState, DockView, IslandView, Seat};

/// One line of what a window says. With a `word` it is a button, and that is what the page says at a click.
#[derive(Debug, Clone, PartialEq)]
pub struct Part {
    pub name: String,
    pub word: Option<Value>,
    /// What the right button of the mouse says there.
    pub menu: Option<Value>,
}

/// What stands on the dock or the island, from top to bottom.
pub fn parts(kind: Kind, view: &Value) -> Vec<Part> {
    let text = |name: String| Part { name, word: None, menu: None };
    let button = |name: &str, word: Value| Part { name: name.into(), word: Some(word), menu: None };
    let mut all = Vec::new();
    match kind {
        Kind::Dock => {
            let Ok(view) = serde_json::from_value::<DockView>(view.clone()) else { return all };
            let seat = |seat: &Seat| Part {
                menu: Some(json!({ "what": "menu", "key": seat.key })),
                ..button(&seat.label, json!({ "what": "open", "key": seat.key }))
            };
            // Behind the edge it is only out of sight: there is no pointer here that could bring it back.
            if let Some(note) = &view.note {
                all.push(text(note.text.clone()));
                all.extend(note.hide.iter().map(|hide| button(hide, json!({ "what": "hide" }))));
                if note.alone {
                    return all;
                }
            }
            all.extend(view.seats.iter().map(seat));
            if view.more > 0 {
                let name = view.labels.more.unwrap_or_else(|| format!("+{}", view.more));
                all.push(button(&name, json!({ "what": "more" })));
            }
            all.extend(view.terminals.iter().map(|t| button(&t.label, json!({ "what": "terminals" }))));
            all.push(button(&view.labels.plus, json!({ "what": "new" })));
            all.push(button(&view.labels.menu, json!({ "what": "menu" })));
        }
        Kind::Island => {
            let Ok(view) = serde_json::from_value::<IslandView>(view.clone()) else { return all };
            let title = [Some(view.title), view.place].into_iter().flatten().filter(|t| !t.is_empty()).collect::<Vec<_>>();
            let Some(card) = view.card else {
                if !title.is_empty() {
                    all.push(button(&title.join(", "), json!({ "what": "open" })));
                }
                return all;
            };
            all.push(text(title.join(", ")));
            all.push(text(card.text));
            if card.state == CardState::Open {
                let answer = |n: u32| json!({ "what": "click", "ticket": card.ticket, "n": n });
                all.extend(card.buttons.iter().map(|b| button(&b.label, answer(b.n))));
            }
            for row in &view.rows {
                let name = row.line.as_ref().map_or_else(|| row.title.clone(), |line| format!("{}: {line}", row.title));
                all.push(button(&name, json!({ "what": "open", "row": row.row })));
            }
        }
    }
    all
}

/// The answer to `WM_GETOBJECT`.
pub fn provider(window: HWND, kind: Kind) -> IRawElementProviderSimple {
    Shown { window, kind }.into()
}

/// Not there any more: the reader asks again for what is.
fn gone() -> Error {
    Error::from_hresult(windows::core::HRESULT(UIA_E_ELEMENTNOTAVAILABLE as i32))
}

/// "Nothing there", which is no error.
fn none() -> Error {
    Error::empty()
}

fn runtime_id(index: usize) -> Result<*mut SAFEARRAY> {
    // SAFETY: an array of two i32, which the caller frees.
    unsafe {
        let id = SafeArrayCreateVector(VT_I4, 0, 2);
        if id.is_null() {
            return Err(none());
        }
        for (at, value) in [UiaAppendRuntimeId as i32, index as i32 + 1].into_iter().enumerate() {
            SafeArrayPutElement(id, &(at as i32), (&raw const value).cast())?;
        }
        Ok(id)
    }
}

/// The window itself.
#[implement(IRawElementProviderSimple, IRawElementProviderFragment, IRawElementProviderFragmentRoot)]
struct Shown {
    window: HWND,
    kind: Kind,
}

/// One part of it, by its number: what it says is looked up when it is asked, so it is never an old view.
#[implement(IRawElementProviderSimple3, IRawElementProviderFragment, IInvokeProvider)]
struct Line {
    window: HWND,
    kind: Kind,
    index: usize,
}

impl Shown {
    fn line(&self, index: usize) -> Result<IRawElementProviderFragment> {
        if index >= super::window::said(self.kind).len() {
            return Err(none());
        }
        Ok(Line { window: self.window, kind: self.kind, index }.into())
    }
}

impl IRawElementProviderSimple_Impl for Shown_Impl {
    fn ProviderOptions(&self) -> Result<ProviderOptions> {
        Ok(ProviderOptions_ServerSideProvider | ProviderOptions_UseComThreading)
    }
    fn GetPatternProvider(&self, _: UIA_PATTERN_ID) -> Result<IUnknown> {
        Err(none())
    }
    fn GetPropertyValue(&self, property: UIA_PROPERTY_ID) -> Result<VARIANT> {
        Ok(match property {
            UIA_ControlTypePropertyId => VARIANT::from(UIA_ToolBarControlTypeId.0),
            _ => VARIANT::default(),
        })
    }
    fn HostRawElementProvider(&self) -> Result<IRawElementProviderSimple> {
        // SAFETY: a live window of this thread.
        unsafe { UiaHostProviderFromHwnd(self.window) }
    }
}

impl IRawElementProviderFragment_Impl for Shown_Impl {
    fn Navigate(&self, direction: NavigateDirection) -> Result<IRawElementProviderFragment> {
        match direction {
            NavigateDirection_FirstChild => self.line(0),
            NavigateDirection_LastChild => self.line(super::window::said(self.kind).len().wrapping_sub(1)),
            _ => Err(none()),
        }
    }
    fn GetRuntimeId(&self) -> Result<*mut SAFEARRAY> {
        // The one of the window counts.
        Err(none())
    }
    fn BoundingRectangle(&self) -> Result<UiaRect> {
        Ok(UiaRect::default())
    }
    fn GetEmbeddedFragmentRoots(&self) -> Result<*mut SAFEARRAY> {
        Err(none())
    }
    fn SetFocus(&self) -> Result<()> {
        Ok(())
    }
    fn FragmentRoot(&self) -> Result<IRawElementProviderFragmentRoot> {
        Ok(self.to_interface())
    }
}

impl IRawElementProviderFragmentRoot_Impl for Shown_Impl {
    fn ElementProviderFromPoint(&self, _: f64, _: f64) -> Result<IRawElementProviderFragment> {
        Err(none())
    }
    fn GetFocus(&self) -> Result<IRawElementProviderFragment> {
        Err(none())
    }
}

impl Line {
    fn part(&self) -> Result<Part> {
        super::window::said(self.kind).get(self.index).cloned().ok_or_else(gone)
    }
}

impl IRawElementProviderSimple_Impl for Line_Impl {
    fn ProviderOptions(&self) -> Result<ProviderOptions> {
        Ok(ProviderOptions_ServerSideProvider | ProviderOptions_UseComThreading)
    }
    fn GetPatternProvider(&self, pattern: UIA_PATTERN_ID) -> Result<IUnknown> {
        if pattern == UIA_InvokePatternId && self.part()?.word.is_some() { Ok(self.to_interface()) } else { Err(none()) }
    }
    fn GetPropertyValue(&self, property: UIA_PROPERTY_ID) -> Result<VARIANT> {
        let part = self.part()?;
        Ok(match property {
            UIA_NamePropertyId => VARIANT::from(BSTR::from(part.name)),
            UIA_ControlTypePropertyId => {
                VARIANT::from(if part.word.is_some() { UIA_ButtonControlTypeId.0 } else { UIA_TextControlTypeId.0 })
            }
            UIA_IsContentElementPropertyId | UIA_IsControlElementPropertyId | UIA_IsEnabledPropertyId => VARIANT::from(true),
            _ => VARIANT::default(),
        })
    }
    fn HostRawElementProvider(&self) -> Result<IRawElementProviderSimple> {
        Err(none())
    }
}

impl IRawElementProviderSimple2_Impl for Line_Impl {
    fn ShowContextMenu(&self) -> Result<()> {
        let menu = self.part()?.menu.ok_or_else(none)?;
        super::window::say(self.kind, &menu);
        Ok(())
    }
}

impl IRawElementProviderSimple3_Impl for Line_Impl {
    fn GetMetadataValue(&self, _: i32, _: UIA_METADATA_ID) -> Result<VARIANT> {
        Ok(VARIANT::default())
    }
}

impl IRawElementProviderFragment_Impl for Line_Impl {
    fn Navigate(&self, direction: NavigateDirection) -> Result<IRawElementProviderFragment> {
        let shown = Shown { window: self.window, kind: self.kind };
        match direction {
            NavigateDirection_Parent => Ok(shown.into()),
            NavigateDirection_NextSibling => shown.line(self.index + 1),
            NavigateDirection_PreviousSibling => self.index.checked_sub(1).map_or_else(|| Err(none()), |at| shown.line(at)),
            _ => Err(none()),
        }
    }
    fn GetRuntimeId(&self) -> Result<*mut SAFEARRAY> {
        runtime_id(self.index)
    }
    fn BoundingRectangle(&self) -> Result<UiaRect> {
        // The panel: a line has no box of its own, the page alone knows it.
        let mut r = RECT::default();
        // SAFETY: a live window and a struct of this function.
        unsafe { GetWindowRect(self.window, &mut r)? };
        let (width, height) = (f64::from(r.right - r.left), f64::from(r.bottom - r.top));
        Ok(UiaRect { left: f64::from(r.left), top: f64::from(r.top), width, height })
    }
    fn GetEmbeddedFragmentRoots(&self) -> Result<*mut SAFEARRAY> {
        Err(none())
    }
    fn SetFocus(&self) -> Result<()> {
        Ok(())
    }
    fn FragmentRoot(&self) -> Result<IRawElementProviderFragmentRoot> {
        Ok(Shown { window: self.window, kind: self.kind }.into())
    }
}

impl IInvokeProvider_Impl for Line_Impl {
    fn Invoke(&self) -> Result<()> {
        let word = self.part()?.word.ok_or_else(gone)?;
        super::window::say(self.kind, &word);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::super::view::{dock_word, island_word};
    use super::*;

    fn fixture() -> Value {
        serde_json::from_str(include_str!("../../../../../test/fixtures/desk-views.json")).unwrap()
    }
    fn names(all: &[Part]) -> Vec<&str> {
        all.iter().map(|part| part.name.as_str()).collect()
    }

    #[test]
    fn a_reader_hears_the_dock_and_presses_what_a_click_would() {
        let views = &fixture()["dock"];
        let all = parts(Kind::Dock, &views["agents"]);
        let seats = ["Claude Code, pracuje", "Codex, czeka na zgodę", "Recenzent, 2 nowe odpowiedzi"];
        assert_eq!(names(&all), [seats.as_slice(), &["Terminale: 1 czeka, 2 pracują", "Nowy czat", "Więcej"]].concat());
        assert_eq!(all[1].word, Some(json!({ "what": "open", "key": "2" })));
        assert!(all.iter().all(|part| dock_word(&part.word.as_ref().unwrap().to_string()).is_some()));
        assert_eq!(all[1].menu, Some(json!({ "what": "menu", "key": "2" })), "the rows of the right button too");
        assert!(all.iter().filter_map(|part| part.menu.as_ref()).all(|word| dock_word(&word.to_string()).is_some()));
        // Behind the edge the dock is out of sight and all there.
        assert_eq!(names(&parts(Kind::Dock, &views["tucked"])), ["Anna, Ola, Piotr", "Nowy czat", "Więcej"]);
        let peek = ["Claude Code", "Recenzent czeka na Ciebie, +1", "Nowy czat", "Więcej"];
        assert_eq!(names(&parts(Kind::Dock, &views["peek"])), peek);
        assert_eq!(names(&parts(Kind::Dock, &views["first"]))[..2], ["Twoi agenci są też tutaj", "Ukryj dok"]);
        assert_eq!(names(&parts(Kind::Dock, &views["hidden"])), ["Dok jest ukryty. Pokażesz go w menu Widok."]);
    }

    #[test]
    fn a_reader_hears_the_whole_request_and_answers_only_an_open_one() {
        let views = &fixture()["island"];
        let all = parts(Kind::Island, &views["ask"]);
        assert_eq!(names(&all), ["Codex, sklep", "npm run build", "Odmów", "Zezwól", "Claude Code: Ma pytanie"]);
        assert_eq!(all[3].word, Some(json!({ "what": "click", "ticket": "t1", "n": 1 })));
        assert!(all.iter().filter_map(|part| part.word.as_ref()).all(|word| island_word(&word.to_string()).is_some()));
        assert_eq!(names(&parts(Kind::Island, &views["cut"])), ["Recenzent", "Zmiany w 12 plikach"]);
        assert_eq!(names(&parts(Kind::Island, &views["working"])), ["Pracują"]);
        assert!(parts(Kind::Island, &views["rest"]).is_empty());
    }
}
