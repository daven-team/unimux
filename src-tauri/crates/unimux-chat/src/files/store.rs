//! `<data>/chat/files.json`: the folders of the page Files, which file lies in which and what the user took out of the list.
//! `{ "version": 1, "folders": FileFolder[], "placed": { fileId: folderId }, "hidden": fileId[] }`
use std::collections::BTreeMap;
use std::io;
use std::path::Path;

use serde::{Deserialize, Serialize};
use unimux_core::json_file::{JsonRead, ensure_private_dir, read_json_file, write_private_file};

use super::FileFolder;
use crate::marks::refuse_newer;
use crate::store::ChatDirs;

const FILE_VERSION: u64 = 1;

#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize)]
pub struct FilesFile {
    pub folders: Vec<FileFolder>,
    pub placed: BTreeMap<String, String>,
    pub hidden: Vec<String>,
}

impl FilesFile {
    /// Leaves out what is broken.
    pub fn load(dirs: &ChatDirs) -> FilesFile {
        let JsonRead::Value(file) = read_json_file(&dirs.files_json()) else { return FilesFile::default() };
        let text = |value: &serde_json::Value| value.as_str().map(str::to_string);
        let folders = file["folders"].as_array().into_iter().flatten().filter_map(|raw| FileFolder::deserialize(raw).ok());
        let placed = file["placed"].as_object().into_iter().flatten();
        FilesFile {
            folders: folders.collect(),
            placed: placed.filter_map(|(id, folder)| Some((id.clone(), text(folder)?))).collect(),
            hidden: file["hidden"].as_array().into_iter().flatten().filter_map(text).collect(),
        }
    }

    /// Fails for a file that a newer unimux wrote or that cannot be read.
    pub fn save(&self, dirs: &ChatDirs) -> io::Result<()> {
        #[derive(Serialize)]
        struct File<'a> {
            version: u64,
            #[serde(flatten)]
            data: &'a FilesFile,
        }
        let path = dirs.files_json();
        refuse_newer(&path, FILE_VERSION)?;
        ensure_private_dir(path.parent().unwrap_or(Path::new("")))?;
        write_private_file(&path, &serde_json::to_string(&File { version: FILE_VERSION, data: self })?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{Value, json};

    #[test]
    fn folders_come_back_and_a_newer_file_is_never_written() {
        let dir = tempfile::tempdir().unwrap();
        let dirs = ChatDirs { root: dir.path().join("chat") };
        assert_eq!(FilesFile::load(&dirs), FilesFile::default());
        let whole = json!({
            "version": 1, "folders": [{ "id": "f", "name": "Raporty" }, { "id": "g", "name": "2026", "parentId": "f" }],
            "placed": { "t/m": "g" }, "hidden": ["t/n"]
        });
        std::fs::create_dir_all(&dirs.root).unwrap();
        std::fs::write(dirs.files_json(), whole.to_string()).unwrap();
        let file = FilesFile::load(&dirs);
        file.save(&dirs).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&std::fs::read(dirs.files_json()).unwrap()).unwrap(), whole);

        let newer =
            r#"{"version":2,"folders":[{"id":"f","name":"A","color":"red"},{"id":3}],"placed":{"a":"f","b":1},"more":{}}"#;
        std::fs::write(dirs.files_json(), newer).unwrap();
        let file = FilesFile::load(&dirs);
        assert_eq!((file.folders.len(), file.placed.len(), file.hidden.len()), (1, 1, 0));
        assert!(file.save(&dirs).is_err());
        assert_eq!(std::fs::read_to_string(dirs.files_json()).unwrap(), newer);
    }
}
