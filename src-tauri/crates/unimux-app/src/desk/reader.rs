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
use super::view::{ButtonKind, CardState, DockView, IslandKind, IslandView, NEW, Seat};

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
            // Which chat is open only shows by the light under its face.
            let open = |key: &str, label: &str| match &view.labels.open {
                Some(open) if view.open.as_deref() == Some(key) => format!("{label}, {open}"),
                _ => label.to_string(),
            };
            let seat = |seat: &Seat| Part {
                menu: Some(json!({ "what": "menu", "key": seat.key })),
                ..button(&open(&seat.key, &seat.label), json!({ "what": "open", "key": seat.key }))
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
                let name = view.labels.more.clone().unwrap_or_else(|| format!("+{}", view.more));
                all.push(button(&name, json!({ "what": "more" })));
            }
            all.extend(view.terminals.iter().map(|t| button(&t.label, json!({ "what": "terminals" }))));
            all.push(button(&open(NEW, &view.labels.plus), json!({ "what": "new" })));
            all.push(button(&view.labels.menu, json!({ "what": "menu" })));
        }
        Kind::Island(_) => {
            let Ok(view) = serde_json::from_value::<IslandView>(view.clone()) else { return all };
            // The window of the chat says itself what is in it; who uses a program stands above it.
            if view.chat && view.kind != IslandKind::Control {
                return all;
            }
            let words = [Some(view.title), if view.open { view.place } else { view.word }];
            let title = words.into_iter().flatten().filter(|t| !t.is_empty()).collect::<Vec<_>>().join(", ");
            if !view.open {
                let title = view.label.unwrap_or(title);
                if !title.is_empty() {
                    all.push(button(&title, json!({ "what": "open" })));
                }
                all.extend(view.menu.map(|menu| button(&menu, json!({ "what": "menu" }))));
                all.extend(view.stop.map(|stop| {
                    let label = stop.key.map_or(stop.label.clone(), |key| format!("{} ({key})", stop.label));
                    button(&label, json!({ "what": "stop" }))
                }));
                return all;
            }
            // An answer opens unimux wherever it is clicked.
            if view.kind == IslandKind::Ready {
                all.push(button(&title, json!({ "what": "open" })));
            } else if !title.is_empty() {
                all.push(text(title));
            }
            if let Some(card) = view.card {
                all.extend(
                    [card.lead, Some(card.text), card.note, card.says].into_iter().flatten().filter(|t| !t.is_empty()).map(text),
                );
                let can_answer = matches!(card.state, CardState::Open | CardState::Failed);
                for b in card.buttons.iter().filter(|b| can_answer || b.kind == ButtonKind::Show) {
                    let name = b.hint.as_ref().map_or_else(|| b.label.clone(), |hint| format!("{}: {hint}", b.label));
                    all.push(button(&name, json!({ "what": "click", "ticket": card.ticket, "n": b.n })));
                }
            }
            for row in &view.rows {
                let name = row.line.as_ref().map_or_else(|| row.title.clone(), |line| format!("{}: {line}", row.title));
                let name = row.word.as_ref().map_or_else(|| name.clone(), |word| format!("{name}, {word}"));
                all.push(button(&name, json!({ "what": "open", "row": row.row })));
                let halt = |stop: &String| button(&format!("{stop}: {}", row.title), json!({ "what": "halt", "row": row.row }));
                all.extend(row.stop.as_ref().map(halt));
            }
            all.extend(view.rest.map(text));
            all.extend(view.facts.iter().map(|fact| text(format!("{}: {}", fact.title, fact.line))));
            all.extend(view.tools.iter().map(|tool| button(&tool.title, json!({ "what": "open", "row": tool.row }))));
            all.extend(view.menu.map(|menu| button(&menu, json!({ "what": "menu" }))));
        }
    }
    all
}

/// The language a window speaks, as the system numbers it; 0 when its view does not say.
pub fn culture(view: &Value) -> i32 {
    match view["lang"].as_str() {
        Some("pl") => 0x0415,
        Some("en") => 0x0409,
        Some("de") => 0x0407,
        Some("es") => 0x0c0a,
        Some("fr") => 0x040c,
        Some("pt") => 0x0816,
        _ => 0,
    }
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
            UIA_CulturePropertyId => match super::window::culture(self.kind) {
                0 => VARIANT::default(),
                culture => VARIANT::from(culture),
            },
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
        assert_eq!(names(&parts(Kind::Dock, &views["first"]))[..2], ["Twoi agenci są też tutaj", "Wyłącz dok"]);
        assert_eq!(names(&parts(Kind::Dock, &views["hidden"])), ["Dok jest wyłączony. Włączysz go w menu Widok."]);
        let open = ["Claude Code", "Recenzent czeka na Ciebie, Czat jest otwarty", "Nowy czat", "Więcej"];
        assert_eq!(names(&parts(Kind::Dock, &views["open"])), open);
    }

    #[test]
    fn a_reader_hears_the_whole_request_and_answers_only_an_open_one() {
        let views = &fixture()["island"];
        let all = parts(Kind::Island(0), &views["ask"]);
        let words = ["Codex, sklep", "Chce uruchomić polecenie", "npm run build", "Buduje sklep"];
        assert_eq!(names(&all), [words.as_slice(), &["Odmów", "Pokaż", "Zezwól", "Więcej"]].concat());
        assert_eq!(all[6].word, Some(json!({ "what": "click", "ticket": "t1", "n": 2 })));
        assert!(all.iter().filter_map(|part| part.word.as_ref()).all(|word| island_word(&word.to_string()).is_some()));
        // Somebody else answered: it can only be opened.
        let over = parts(Kind::Island(0), &views["cut"]);
        assert_eq!(
            over.iter().filter(|part| part.word.is_some()).map(|part| &part.name).collect::<Vec<_>>(),
            ["Pokaż", "Więcej"]
        );
        assert!(names(&over).contains(&"Już odpowiedziano"));
        assert_eq!(names(&parts(Kind::Island(0), &views["asks"])), ["Codex, Czeka na zgodę, i jeszcze 2"]);
        let agents = parts(Kind::Island(0), &views["agents"]);
        let first = ["Pracuje", "Claude Code: Eksport raportu, Czyta pliki", "Zatrzymaj: Claude Code", "Codex: Limit do 18:30"];
        assert_eq!(names(&agents), [first.as_slice(), &["i jeszcze 3", "Nowy czat", "Otwórz unimux", "Więcej"]].concat());
        assert_eq!(agents[2].word, Some(json!({ "what": "halt", "row": 0 })));
        let quiet = parts(Kind::Island(0), &views["quiet"]);
        let said = ["Recenzent: Koszyk liczy już rabaty., Nieprzeczytane: 2", "Claude Code: Raport jest w folderze."];
        assert_eq!(names(&quiet)[1..3], said);
        assert_eq!(names(&quiet)[3..5], ["Limit Claude Code: 86%, do 18:30", "Zaplanowane: Przegląd zmian, jutro 09:00"]);
        assert_eq!(quiet[5].word, Some(json!({ "what": "open", "row": 2 })));
        assert!(parts(Kind::Island(0), &views["rest"]).is_empty());
        assert!(parts(Kind::Island(0), &views["chat"]).is_empty(), "the window of the chat says what is in it");
        let control = parts(Kind::Island(0), &views["control"]);
        assert_eq!(names(&control), ["Claude używa: Notatnik", "Zatrzymaj (Ctrl+Alt+Esc)"]);
        // The way to stop it is there above a chat too.
        let mut above = views["control"].clone();
        above["chat"] = json!(true);
        assert_eq!(names(&parts(Kind::Island(0), &above)), ["Claude używa: Notatnik", "Zatrzymaj (Ctrl+Alt+Esc)"]);
        assert_eq!(names(&parts(Kind::Island(0), &views["unread"])), ["Nieprzeczytane: 3"]);
        assert_eq!(
            names(&parts(Kind::Island(0), &views["menu"])),
            ["Codex, sklep", "Otwórz unimux", "Ukryj na godzinę", "Więcej"]
        );
    }

    #[test]
    fn a_reader_is_told_which_language_it_reads() {
        assert_eq!(culture(&fixture()["island"]["rest"]), 0x0415);
        let of = |language: &str| culture(&json!({ "lang": language }));
        assert_eq!(["en", "de", "es", "fr", "pt", ""].map(of), [0x0409, 0x0407, 0x0c0a, 0x040c, 0x0816, 0]);
    }
}
