use std::path::Path;

use super::*;
use crate::event::MediaOrigin;
use crate::media::{NewMedia, Roots, open_resolved};
use crate::store::test_support::scratch;

#[test]
fn a_copy_tells_what_became_of_its_original() {
    let dir = tempfile::tempdir().unwrap();
    let (dirs, thread) = scratch();
    let store = MediaStore::new(&dirs);
    let place = |root: &Path| MediaPlace { base: root.to_path_buf(), roots: Roots::new([root.to_path_buf()]).on_this_computer() };
    let source = dir.path().join("umowa.txt");
    std::fs::write(&source, "one").unwrap();
    let file = open_resolved(&std::fs::canonicalize(&source).unwrap()).unwrap();
    let media = store.add_file(&(&thread).into(), file, NewMedia::new("umowa.txt", MediaOrigin::User)).unwrap();
    let place = place(dir.path());
    assert_eq!(store.original(&media, &place), Some(Original::Same));
    std::fs::write(&source, "two").unwrap();
    assert_eq!(store.original(&media, &place), Some(Original::Changed), "as large as before");
    std::fs::remove_file(&source).unwrap();
    assert_eq!(store.original(&media, &place), Some(Original::Gone));
    let pasted = store.add_bytes(&(&thread).into(), b"x", NewMedia::new("a.txt", MediaOrigin::User)).unwrap();
    assert_eq!(store.original(&pasted, &place), None);
}

#[test]
fn a_copy_is_marked_as_kept_and_its_start_can_be_read() {
    let (dirs, thread) = scratch();
    let store = MediaStore::new(&dirs);
    let media = store.add_bytes(&(&thread).into(), b"0123456789", NewMedia::new("a.txt", MediaOrigin::Viewed)).unwrap();
    let ids = HashSet::from([media.id.clone()]);
    let index = || std::fs::read_to_string(dirs.media_dir().join(&thread.0).join(INDEX)).unwrap();
    store.set_kept(&thread, &ids, true).unwrap();
    assert!(index().contains("isKept"));
    store.set_kept(&thread, &ids, false).unwrap();
    assert!(!index().contains("isKept"));
    let stored = store.get(&(&thread).into(), &media.id).unwrap();
    assert_eq!(store.read_start(&stored, 4).unwrap(), b"0123");
    let [listed] = &store.listed(&thread).unwrap()[..] else { panic!() };
    assert!(listed.is_there && listed.at.is_some() && listed.removed.is_none());
}
