//! The programs of the Start menu: found by their name, started without arguments and without an address.

use std::os::windows::process::CommandExt;
use std::process::Command;

use windows::Win32::Storage::EnhancedStorage::{PKEY_AppUserModel_ID, PKEY_Link_Arguments, PKEY_Link_TargetParsingPath};
use windows::Win32::System::Com::{CoTaskMemFree, IBindCtx};
use windows::Win32::UI::Shell::{
    BHID_EnumItems, IEnumShellItems, IShellItem, IShellItem2, SHCreateItemFromParsingName, SIGDN_NORMALDISPLAY,
};
use windows::core::{Interface, PWSTR, w};

use super::program::{Known, Programs};
use crate::helper::Scope;
use crate::model::ControlError;
use crate::policy::file_stem;

/// An installed program.
#[derive(Debug, Clone, PartialEq)]
pub struct Installed {
    pub name: String,
    pub program: Known,
    /// What the entry tells the program when it starts (`--reset`): the program is the allowed one, what it does may be anything.
    pub orders: Option<String>,
    pub start: How,
}

#[derive(Debug, Clone, PartialEq)]
pub enum How {
    /// By its id in the Start menu, through Explorer: started from here it would end together with the helper.
    Menu(String),
    /// A program of [`Scope::Only`].
    File(String),
}

/// Takes a string of Windows and frees it.
unsafe fn taken(text: PWSTR) -> Option<String> {
    // SAFETY: the caller got the string from the shell.
    unsafe {
        let out = (!text.is_null()).then(|| text.to_string().ok()).flatten();
        CoTaskMemFree(Some(text.0.cast()));
        out
    }
}

/// Every program of the Start menu that is one: no documents, links and scripts.
pub fn installed(programs: &mut Programs) -> Vec<Installed> {
    if let Scope::Only(paths) = programs.scope().clone() {
        let of = |path: &std::path::PathBuf| {
            let path = path.to_string_lossy().into_owned();
            Installed { name: file_stem(&path).into(), program: programs.of_file(&path), orders: None, start: How::File(path) }
        };
        return paths.iter().map(of).collect();
    }
    menu()
        .into_iter()
        .filter_map(|Entry { name, id, target, orders }| {
            let program = match target {
                Some(path) if path.to_lowercase().ends_with(".exe") => programs.of_file(&path),
                Some(_) => return None,
                // An app of the Store: `Family!App`.
                None => programs.of_app(Some(&id).filter(|id| id.contains('!'))?, &name),
            };
            Some(Installed { name, program, orders, start: How::Menu(id) })
        })
        .collect()
}

struct Entry {
    name: String,
    id: String,
    target: Option<String>,
    orders: Option<String>,
}

/// Every entry of the Start menu.
fn menu() -> Vec<Entry> {
    let mut out = Vec::new();
    // SAFETY: COM runs on this thread; strings are freed by `taken`.
    unsafe {
        let Ok(folder) = SHCreateItemFromParsingName::<_, _, IShellItem>(w!("shell:AppsFolder"), None::<&IBindCtx>) else {
            return out;
        };
        let Ok(items) = folder.BindToHandler::<_, IEnumShellItems>(None::<&IBindCtx>, &BHID_EnumItems) else { return out };
        loop {
            let mut item = [None];
            if items.Next(&mut item, None).is_err() {
                break;
            }
            let Some(item) = item[0].take() else { break };
            let Some(name) = item.GetDisplayName(SIGDN_NORMALDISPLAY).ok().and_then(|text| taken(text)) else { continue };
            let Ok(item) = item.cast::<IShellItem2>() else { continue };
            let read = |key| item.GetString(key).ok().and_then(|text| taken(text)).filter(|text| !text.is_empty());
            let Some(id) = read(&PKEY_AppUserModel_ID) else { continue };
            out.push(Entry { name, id, target: read(&PKEY_Link_TargetParsingPath), orders: read(&PKEY_Link_Arguments) });
        }
    }
    out
}

impl Installed {
    #[cfg(test)]
    pub fn of_menu(name: &str, program: Known, orders: Option<&str>, id: &str) -> Self {
        Self { name: name.into(), program, orders: orders.map(String::from), start: How::Menu(id.into()) }
    }

    /// Whether Windows could start `other` in its place: it finds an entry by its id alone, in any letters.
    pub fn is_mixed_up_with(&self, other: &Self) -> bool {
        let is_one = match (&self.start, &other.start) {
            (How::Menu(own), How::Menu(id)) => own.to_lowercase() == id.to_lowercase(),
            _ => false,
        };
        is_one && (self.program.key != other.program.key || self.orders != other.orders)
    }

    pub fn start(&self) -> Result<(), ControlError> {
        let failed = |_| ControlError::Failed;
        match &self.start {
            How::Menu(id) if id.contains(['"', '\0', '\r', '\n']) => Err(ControlError::Failed),
            How::Menu(id) => {
                let explorer = std::env::var_os("SystemRoot").map(|root| std::path::PathBuf::from(root).join("explorer.exe"));
                let mut command = Command::new(explorer.ok_or(ControlError::Failed)?);
                command.raw_arg(format!("\"shell:AppsFolder\\{id}\"")).spawn().map(drop).map_err(failed)
            }
            How::File(path) => Command::new(path).spawn().map(drop).map_err(failed),
        }
    }
}
