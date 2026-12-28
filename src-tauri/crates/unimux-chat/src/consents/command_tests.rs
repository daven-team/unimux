use super::*;

fn name(text: &str, shell: Shell) -> Option<String> {
    rule_of(text, shell).map(Rule::name)
}

fn posix(text: &str) -> Option<String> {
    name(text, Shell::Posix)
}

/// What the project in `D:/Work/My App` is offered.
fn in_project(text: &str, shell: Shell) -> Option<String> {
    let root = if cfg!(windows) { "D:\\Work\\My App" } else { "/work/My App" };
    read(text, shell, Some(&Place { root: root.into(), dir: root.into() }))?.rule.map(Rule::name)
}

const ALL: [Shell; 3] = [Shell::Posix, Shell::PowerShell, Shell::Unknown];

#[test]
fn the_daily_commands_of_a_project_have_a_rule() {
    for (text, rule) in [
        ("npm run build", "npm run"),
        ("npm run test:unit -- src/a.test.ts", "npm run"),
        ("npm test", "npm test"),
        ("npm ci", "npm ci"),
        ("npm.cmd run dev", "npm run"),
        ("cargo test -p unimux-chat consents --no-fail-fast", "cargo test"),
        ("cargo clippy --all-targets -- -D warnings", "cargo clippy"),
        ("git status --short", "git status"),
        ("git log --oneline -20", "git log"),
        ("git commit -m \"fix: a card, and its words\"", "git commit"),
        ("go test ./...", "go test"),
        ("ls -la src", "ls"),
        ("grep -rn \"fn main\" src", "grep"),
        ("make build", "make"),
        ("mkdir -p src/new", "mkdir"),
    ] {
        for shell in ALL {
            assert_eq!(name(text, shell).as_deref(), Some(rule), "{text} in {shell:?}");
        }
    }
    let powershell = |text: &str| name(text, Shell::PowerShell);
    assert_eq!(powershell("Get-ChildItem -Recurse src\\renderer").as_deref(), Some("get-childitem"));
    assert_eq!(powershell("get-content .\\package.json -TotalCount 20").as_deref(), Some("get-content"));
    // The names of PowerShell mean nothing elsewhere, and a backslash there hides the next letter.
    assert_eq!(posix("Get-ChildItem src"), None);
    assert_eq!(posix("cat src\\a.ts"), None);
}

/// One simple command only: whatever a shell would join, replace, redirect or run in the background is no rule.
#[test]
fn anything_but_one_simple_command_has_no_rule() {
    for text in [
        "npm run build && rm -rf src",
        "npm run build || rm x",
        "npm run build; rm x",
        "npm run build | sh",
        "npm run build & rm x",
        "npm run build&",
        "npm run build\nrm x",
        "npm run build\r\nrm x",
        "npm run build\trm",
        "npm run $(rm x)",
        "npm run `rm x`",
        "npm run \"$(rm x)\"",
        "npm run \"`rm x`\"",
        "npm run $X",
        "npm run ${X}",
        "npm run \"$X\"",
        "npm run build > out.txt",
        "npm run build >> package.json",
        "npm run build < in.txt",
        "npm run build 2>&1 &",
        "npm run build 2>x",
        "npm run build 2>&1 > x",
        "npm run (rm x)",
        "npm run {a,b}",
        "npm run *",
        "npm run a?",
        "npm run [a]",
        "npm run # rm",
        "npm run ~/x",
        "npm run a^b",
        "npm run a!b",
        "npm run 'build",
        "npm run \"build",
        "npm run 'a'b",
        "npm run a'b'",
        "npm run \"a\"\"b\"",
        "NODE_OPTIONS=--require=./x npm run build",
        "npm run build\u{0}",
        "npm run build\u{a0}x",
        "npm run bu\u{200b}ild",
        "npm run \u{2026}",
        "",
        " ",
    ] {
        for shell in ALL {
            assert_eq!(name(text, shell), None, "{text:?} in {shell:?}");
        }
    }
}

#[test]
fn what_one_shell_reads_differently_has_no_rule_there() {
    // PowerShell: a stop of parsing, a table, an array, a call, its own quotes, a script block.
    for text in ["npm run --% build", "npm run @args", "npm run a,b", "& npm run build", ". npm run build", "git log -n%PATH%"] {
        assert_eq!(name(text, Shell::PowerShell), None, "{text}");
        assert_eq!(name(text, Shell::Unknown), None, "{text}");
    }
    assert_eq!(name("git commit -m \"a\u{201d}; rm x; \u{201d}b\"", Shell::PowerShell), None);
    // cmd: a variable also between quotes, and a single quote is a letter.
    for text in ["git commit -m \"%PATH%\"", "git commit -m 'a b'", "git commit -m \"a ^\""] {
        assert_eq!(name(text, Shell::Unknown), None, "{text}");
    }
    assert_eq!(posix("git commit -m 'zażółć $x `y`'").as_deref(), Some("git commit"));
    assert_eq!(posix("git commit -m \"cost: $5\""), None);
}

/// These run what their arguments say, or start any program: neither ordinary nor ever offered with free arguments.
#[test]
fn interpreters_and_runners_have_no_rule() {
    for text in [
        "node -e x",
        "node script.js",
        "node",
        "python -c x",
        "python3 x.py",
        "py x.py",
        "ruby -e x",
        "perl -e x",
        "php -r x",
        "deno run x.ts",
        "bun x",
        "bun run x",
        "bunx tool",
        "npx tool",
        "npm exec tool",
        "npm x tool",
        "npm create vite",
        "npm init x",
        "pnpm dlx tool",
        "pnpm exec tool",
        "yarn dlx tool",
        "yarn tool",
        "yarn run tool",
        "uvx tool",
        "uv run x",
        "pipx run tool",
        "tsx x.ts",
        "bash -c x",
        "bash x.sh",
        "sh -c x",
        "zsh -c x",
        "powershell -Command x",
        "pwsh -c x",
        "cmd /c x",
        "wsl ls",
        "iex x",
        "eval x",
        "exec ls",
        "source x",
        "env ls",
        "env X=1 ls",
        "xargs rm",
        "find . -exec rm x",
        "find . -name x -delete",
        "find . -fprint x",
        "find . -ok rm x",
        "sudo ls",
        "time ls",
        "nohup ls",
        "timeout 5 ls",
        "watch ls",
        "nice ls",
        "ssh host ls",
        "docker run x",
        "docker exec x ls",
        "awk x a",
        "sed -i x a",
        "sed -n w/x a",
        "sed -n 1e a",
        "sed -n",
        "sort -o x a",
        "sort --compress-program=x a",
        "git -c core.pager=x log",
        "git -C ../x status",
        "git --exec-path=x status",
        "git config alias.x y",
        "git x",
        "git push",
        "git push origin main",
        "git reset --hard",
        "git clean -fd",
        "git checkout x",
        "git checkout -- a.ts",
        "git checkout -b x -- a.ts",
        "git stash",
        "git stash drop",
        "git rebase main",
        "git diff --ext-diff",
        "git diff --output=x",
        "git log --output=x",
        "git fetch --upload-pack=x origin",
        "git fetch https://x.test/a",
        "git fetch ext::x",
        "git fetch git@x.test:a",
        "git branch -D x",
        "git commit --amend",
        "git commit --no-verify",
        "rm x",
        "mv a b",
        "cp a b",
        "chmod +x a",
        "curl x.test",
        "wget x.test",
        "kill 1",
        "npm publish",
        "npm install left-pad",
        "npm install -g x",
        "npm config set x y",
        "npm run",
        "npm run env",
        "npm run -w pkg env",
        "npm run --workspace pkg env",
        "npm run env -w pkg",
        "npm run --prefix=x build",
        "npm --prefix x run build",
        "npm run --script-shell=x build",
        "npm run --node-options=x build",
        "cargo install x",
        "cargo publish",
        "cargo --config x build",
        "cargo test --config=x",
        "cargo +nightly build",
        "go run x.go",
        "go test -exec x",
        "go build -toolexec x",
        "go generate",
        "make SHELL=x",
        "make -f x",
        "make -C x",
        "make --eval=x",
        "eslint -c x",
        "eslint --rulesdir x",
        "prettier --plugin=x a",
        "jest --config=x",
        "vitest --config=x",
        "tsc --plugins x",
        "rg --pre x y",
        "pytest -p x",
        "pytest -c x",
        "printenv",
        "./gradlew build",
        "./npm run build",
        "/tmp/npm run build",
        "C:/x/npm run build",
        "\"npm\" run build",
    ] {
        for shell in ALL {
            assert_eq!(name(text, shell), None, "{text} in {shell:?}");
        }
    }
}

#[test]
fn code_behind_the_two_dashes_has_no_rule() {
    for rest in [
        "-e x",
        "-ex",
        "-p x",
        "-c x",
        "--eval x",
        "--eval=x",
        "--require ./x",
        "--import=./x",
        "--config x",
        "--loader=x",
        "-r x",
        "-C linker=x.sh",
    ] {
        assert_eq!(posix(&format!("npm run tool -- {rest}")), None, "{rest}");
    }
    assert!(posix("npm run tool -- --bail src").is_some());
    // Only plain letters: a .cmd reads them once more.
    assert_eq!(posix("npm run tool -- \"a&calc\""), None);
    assert_eq!(posix("npm run tool \"a|b\""), None);
}

#[test]
fn a_word_that_leads_out_of_the_folder_or_to_a_secret_has_no_rule() {
    for word in [
        "/etc/passwd",
        "../x",
        "a/../../x",
        "C:/Windows/x",
        "a=/etc/x",
        "a,/etc/x",
        "file:///etc/passwd",
        ".env",
        ".env.local",
        "config/.env",
        "server.pem",
        "deploy.key",
        "id_rsa",
        ".ssh/config",
        ".aws/credentials",
        ".npmrc",
        ".git/config",
        "credentials.json",
        "secrets.yaml",
    ] {
        for text in [format!("cat {word}"), format!("cat \"{word}\""), format!("git add {word}"), format!("grep -n x {word}")] {
            assert_eq!(posix(&text), None, "{text}");
        }
    }
    assert_eq!(name("Get-Content ..\\x", Shell::PowerShell), None);
    assert_eq!(name("Get-Content \\\\host\\share\\x", Shell::PowerShell), None);
    assert_eq!(name("Get-Content .\\.env", Shell::PowerShell), None);
    assert_eq!(posix("grep x \"my file/../../x\""), None);
    assert_eq!(posix("echo \"see /etc/passwd\""), None);
    assert!(posix("cat .env.example").is_some() && posix("cat a.b/c-d_e.ts").is_some());
}

#[test]
fn risky_words_are_found_anywhere_in_a_command() {
    for text in [
        "rm -rf build",
        "git push",
        "git reset --hard",
        "cd x && RM a",
        "Remove-Item x",
        "npm publish",
        "npm i -g x",
        "kubectl delete pod",
        "git checkout -- .",
        "git clean -fd",
        "git stash",
        "terraform apply",
        "docker compose down -v",
        "mv a ../b",
        "node a.mjs > ../x",
    ] {
        assert!(is_risky(text), "{text}");
    }
    for text in ["node build.mjs", "python x.py", "firmware --check", "npx vitest run", "node a.mjs 2>&1"] {
        assert!(!is_risky(text), "{text}");
    }
}

#[test]
fn only_a_shell_of_the_system_is_looked_into() {
    let inner = |text: &str| unwrapped(text);
    let posix = |script: &str| Some((Shell::Posix, script.to_string()));
    assert_eq!(inner("/bin/zsh -lc 'npm run build'"), posix("npm run build"));
    assert_eq!(inner("/bin/bash -lc \"echo \\\"a\\\" && ls\""), posix("echo \"a\" && ls"));
    assert_eq!(inner("/bin/bash -lc ls"), posix("ls"));
    let windows = r#""C:\\WINDOWS\\System32\\WindowsPowerShell\\v1.0\\powershell.exe" -Command 'npm run build'"#;
    assert_eq!(inner(windows), Some((Shell::PowerShell, "npm run build".into())));
    for text in [
        "bash -lc ls",
        "./bash -lc ls",
        "/tmp/bash -lc ls",
        "/bin/bash -lc ls x",
        "/bin/bash -x -c ls",
        "/bin/bash --rcfile x -c ls",
        "/bin/bash -lc ls; rm x",
        "/bin/bash -lc 'ls",
        "/bin/python -c ls",
        "C:/x/powershell.exe -Command ls",
        "npm run build",
        "",
    ] {
        assert_eq!(inner(text), None, "{text}");
    }
}

#[test]
fn a_script_that_publishes_or_drops_data_has_no_rule() {
    for text in [
        "npm run publish-release -- patch --title x",
        "npm run deploy",
        "npm run predeploy",
        "npm run deploy:prod",
        "npm run db:reset",
        "npm run dbReset",
        "npm run prisma.migrate",
        "npm run seed",
        "npm run cargo -- publish",
        "npm run build -- --publish",
        "pnpm run upload",
        "make deploy",
        "make publish",
        "make db/drop",
        "make install",
        "npm run prerelease",
        "npm run autorelease",
        "npm run releases",
        "npm run DBReset",
        "npm run resetdb",
        "npm run publish.js",
        "npm run task -- db.reset",
        "npm run task -- --publish=a.ts",
        "npm run tsx -- scripts/deploy.ts",
        "cargo run -- migrate",
    ] {
        for shell in ALL {
            assert_eq!(name(text, shell), None, "{text} in {shell:?}");
        }
    }
    for text in [
        "npm run format",
        "npm run build:check",
        "npm run dropdown",
        "npm run cargo -- build --release",
        "npm run build:preset",
        "npm run test -- src/publish.test.ts",
        "npm run test src/file-upload.test.ts",
        "npm run test -- --testPathPattern=src/deploy.test.ts",
        "npm run lint -- src/release.ts",
        "cargo run -- fixtures/deploy.json",
        "cargo build --release",
        "make build",
    ] {
        assert!(posix(text).is_some(), "{text}");
    }
    for text in [
        "git push",
        "npm publish",
        "x && git push origin",
        "./deploy.sh",
        "node scripts/publish-release.mjs",
        "gh release create",
    ] {
        assert!(sends_out(text), "{text}");
    }
    assert!(sends_out("npm run prerelease") && sends_out("npx tsx scripts/deploy.ts"));
    assert!(!sends_out("npx vitest run src/publish.test.ts") && !sends_out("node a.mjs docs/releases/1.md"));
    assert!(!sends_out("cargo build --release && node a.mjs") && !sends_out("rm -rf build"));
}

/// Windows PowerShell 5.1 hands `'a b" --pre "rm'` to a program as `"a b"`, `--pre` and `"rm"`.
#[test]
fn a_quote_in_a_text_of_powershell_has_no_rule() {
    let powershell = |text: &str| name(text, Shell::PowerShell);
    for text in [
        "rg -n 'a b\" --pre \"rm' src",
        "git commit -m 'a b\" --no-verify \"c'",
        "grep 'x\" -f \"y'",
        "rg 'a b\\' src",
        "rg \"a b\\\" src",
        "git commit -m ''",
    ] {
        assert_eq!(powershell(text), None, "{text}");
    }
    assert!(powershell("rg 'a.b' src").is_some() && powershell("git commit -m \"fix: a\\b c\"").is_some());
    // npm.ps1 loses the two dashes, so npm would take the option.
    assert_eq!(powershell("npm run build -- --script-shell=python"), None);
    assert!(powershell("npm run build -- src").is_some() && posix("npm run test:unit -- --watch=false src/a.test.ts").is_some());
}

#[test]
fn the_drives_of_powershell_that_are_no_disk_have_no_rule() {
    for text in [
        "Get-ChildItem env:",
        "ls env:",
        "Get-Content env:OPENAI_API_KEY",
        "cat env:OPENAI_API_KEY",
        "Get-ChildItem HKCU:Software",
        "mkdir HKCU:Software/x",
        "Test-Path -Path=env:X",
    ] {
        assert_eq!(name(text, Shell::PowerShell), None, "{text}");
        assert_eq!(name(text, Shell::Unknown), None, "{text}");
    }
}

#[test]
fn a_folder_of_another_drive_is_not_in_the_project() {
    for text in ["rg x \"C:..\"", "rg x \"C:Users\"", "grep -rn x \"C:..\""] {
        for shell in ALL {
            assert_eq!(name(text, shell), None, "{text} in {shell:?}");
        }
    }
    assert!(posix("git commit -m \"a: b\"").is_some());
}

/// How agents write the plain commands all day.
#[test]
fn a_call_with_a_folder_before_it_and_a_filter_behind_it_is_still_one() {
    for (text, rule) in [
        ("npm test 2>&1 | tail -30", "npm test"),
        ("npm test 2>/dev/null", "npm test"),
        ("npm test 2>&1 | grep -E \"FAIL|Error\" | head -5", "npm test"),
        ("cd sub && npm test", "npm test"),
        ("cd sub && cargo test 2>&1 | tail -5", "cargo test"),
        ("git --no-pager diff --stat", "git diff"),
        ("git diff HEAD~1", "git diff"),
        ("git diff HEAD~1 -- src/a.ts", "git diff"),
        ("grep -rn foo --exclude=.env* .", "grep"),
        ("grep -rn \".*foo\" src", "grep"),
        ("git diff main..HEAD^ -w", "git diff"),
        ("git show HEAD^", "git show"),
        ("git log --oneline -5 --format=%h", "git log"),
        ("git log --format=\"%h %s\"", "git log"),
        ("git stash list", "git stash list"),
        ("git checkout -b fix/x", "git checkout -b"),
        ("git commit -m \"fix: a\n\nlonger\"", "git commit"),
        ("grep -rn --include=*.ts foo src", "grep"),
        ("grep -rn --include=\"*.ts\" --exclude-dir=node_modules foo src", "grep"),
        ("grep -rnE \"a\\.b\" src", "grep"),
        ("grep -rn \"/api/\" src", "grep"),
        ("sed -n 1,20p a.ts", "sed -n"),
        ("sed -n '5p' a.ts", "sed -n"),
        ("find . -name \"*.ts\" -type f", "find"),
        ("sort -rn a.txt", "sort"),
        ("ls -lart src", "ls"),
    ] {
        assert_eq!(posix(text).as_deref(), Some(rule), "{text}");
    }
    assert!(name("Get-Content a.ts | Select-Object -First 5", Shell::PowerShell).is_some());
    for text in [
        "npm test | sh",
        "npm test | tail -5 | sh",
        "npm test | tee x",
        "npm test || tail x",
        "npm test |& tail",
        "npm test | grep x > y",
        "npm test | grep x /etc/passwd",
        "npm test | npm run b",
        "cd sub; npm test",
        "cd sub && cd x && npm test",
        "cd sub && npm test && rm x",
        "cd -P x && npm test",
        "cd $X && npm test",
        "cd ~ && npm test",
        "cd .git && cat config",
        "x && npm test",
        "npm test 2>&1 | \"tail\" x",
        "grep \"a\\\" && rm x && echo \\\"\" y",
        "grep -A 3 \"/etc/passwd\" \"/etc/passwd\"",
        "git diff ../x",
        "git diff ..",
        "cat HEAD~1",
        "ls *.ts",
        "grep --file=*.ts x",
        "grep -rh \"\" --include=.env* .",
        "grep -rh \"\" --include=.env .",
        "grep -rh \"\" --include=*.pem .",
        "grep -rh \"\" --include=\"*.env*\" .",
        "grep -rh \"\" --include \"*.env*\" .",
        "rg \"\" -g \"*.env*\"",
        "git diff -- .env",
        "git diff -- ../x",
    ] {
        assert_eq!(posix(text), None, "{text}");
    }
    assert!(read("cd D:/x && npm test", Shell::Unknown, None).is_none());
    assert_eq!(read("cd sub && npm test", Shell::Posix, None).unwrap().into.as_deref(), Some("sub"));
}

#[test]
fn the_whole_path_of_a_file_of_the_project_is_one_of_its_files() {
    let root = if cfg!(windows) { "D:/Work/My App" } else { "/work/My App" };
    let quoted = |path: &str| in_project(&format!("cat \"{root}/{path}\""), Shell::Posix);
    assert_eq!(quoted("src/a.ts").as_deref(), Some("cat"));
    for path in ["../x", ".env", ".git/config", "a b", "$X"] {
        assert_eq!(quoted(path), None, "{path}");
    }
    assert_eq!(in_project(&format!("cat \"{root}-other/a.ts\""), Shell::Posix), None);
    if cfg!(windows) {
        assert!(in_project("cat \"/d/work/my app/src/a.ts\"", Shell::Posix).is_some());
        assert!(in_project("Get-Content \"D:\\Work\\My App\\a.ts\"", Shell::PowerShell).is_some());
        assert_eq!(in_project("Get-Content \"D:\\Work\\Other\\a.ts\"", Shell::PowerShell), None);
    }
}

#[test]
fn a_folder_that_is_there_is_what_a_script_works_on() {
    let dir = tempfile::tempdir().unwrap();
    std::fs::create_dir_all(dir.path().join("sub/src/publish")).unwrap();
    let place = Place { root: dir.path().into(), dir: dir.path().into() };
    let rule = |text: &str| read(text, Shell::Posix, Some(&place)).unwrap().rule;
    assert!(rule("npm run test -- sub/src/publish").is_some() && rule("cd sub && npm run test -- src/publish").is_some());
    assert!(rule("npm run test -- src/publish").is_none() && rule("npm run sub/src/publish").is_none());
}
