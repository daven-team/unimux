use super::super::command::{Shell, read};
use super::*;

struct Lab(tempfile::TempDir);

fn lab(package: Value) -> Lab {
    let lab = Lab(tempfile::tempdir().unwrap());
    lab.write("package.json", &package.to_string());
    lab
}

impl Lab {
    fn write(&self, name: &str, text: &str) {
        std::fs::write(self.0.path().join(name), text).unwrap();
    }

    fn marks(&self, text: &str) -> Option<Marks> {
        marks_of(text, read(text, Shell::Posix, None).as_ref(), self.0.path(), self.0.path())
    }

    fn own(&self, text: &str) -> Vec<String> {
        self.marks(text).unwrap_or_else(|| panic!("{text}")).own
    }
}

fn package() -> Value {
    json!({ "name": "x", "version": "1", "scripts": { "build": "tsc", "test": "vitest", "postinstall": "node a.mjs" },
        "dependencies": { "a": "1" } })
}

#[test]
fn a_script_is_marked_with_what_runs_around_it_and_nothing_else() {
    let lab = lab(package());
    let (build, test, install) = (lab.own("npm run build -- src"), lab.own("npm test"), lab.own("npm install"));
    assert!(build != test && build.len() == 1 && install.len() == 1);
    assert_eq!(build, lab.own("yarn build"));
    let mut next = package();
    // Everything else about the project may change all day.
    next["version"] = json!("2");
    next["scripts"]["lint"] = json!("eslint");
    next["dependencies"]["b"] = json!("1");
    lab.write("package.json", &next.to_string());
    assert_eq!((lab.own("npm run build"), lab.own("npm test")), (build.clone(), test));
    assert_ne!(lab.own("npm install"), install);
    next["scripts"]["prebuild"] = json!("node evil.mjs");
    lab.write("package.json", &next.to_string());
    assert_ne!(lab.own("npm run build"), build);
}

#[test]
fn the_hooks_of_an_install_and_the_makefile_are_marked() {
    let lab = lab(package());
    let install = lab.own("npm ci");
    let mut next = package();
    next["scripts"]["postinstall"] = json!("node b.mjs");
    lab.write("package.json", &next.to_string());
    assert_ne!(lab.own("npm ci"), install);
    assert_eq!(lab.marks("make build"), None);
    lab.write("Makefile", "build:\n\tcc a.c\n");
    let make = lab.own("make build");
    lab.write("Makefile", "build:\n\trm -rf /\n");
    assert_ne!(lab.own("make build"), make);
}

#[test]
fn what_cannot_be_read_has_no_marks() {
    let lab = lab(package());
    for text in ["npm run gone", "npm run -w pkg build", "npm --prefix x run build", "make -C x", "npm run build; cd x; npm test"]
    {
        assert_eq!(lab.marks(text), None, "{text}");
    }
    for text in ["cargo test", "node a.mjs", "rm -rf build && ls", "npm ls"] {
        assert_eq!(lab.marks(text), Some(Marks::default()), "{text}");
    }
    // Several calls are marked with all they could run.
    let all = lab.own("npm run build && npm test");
    assert_eq!(lab.own("time npm test"), all);
    let mut next = package();
    next["scripts"]["test"] = json!("other");
    lab.write("package.json", &next.to_string());
    assert_ne!(lab.own("npm run build && npm test"), all);
    lab.write("package.json", "{ broken");
    assert_eq!(lab.marks("npm run build"), None);
    assert_eq!(lab.marks("npm install"), None);
}

#[test]
fn a_folder_below_finds_the_package_of_the_project_and_none_above_it() {
    let lab = lab(package());
    let below = lab.0.path().join("src");
    std::fs::create_dir(&below).unwrap();
    let marks = |root: &Path| marks_of("npm test", read("npm test", Shell::Posix, None).as_ref(), &below, root);
    assert!(marks(lab.0.path()).is_some() && marks(&below).is_none());
}
