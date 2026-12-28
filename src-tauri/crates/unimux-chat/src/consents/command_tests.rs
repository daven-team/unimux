use super::*;

fn name(text: &str, shell: Shell) -> Option<String> {
    rule_of(text, shell).map(Rule::name)
}

fn posix(text: &str) -> Option<String> {
    name(text, Shell::Posix)
}

const ALL: [Shell; 3] = [Shell::Posix, Shell::PowerShell, Shell::Unknown];

#[test]
fn the_daily_commands_of_a_project_have_a_rule() {
    for (text, rule) in [
        ("npm run build", "npm run"),
        ("npm run test:unit -- --watch=false src/a.test.ts", "npm run"),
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
        "npm run build 2>&1",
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
        "find . -name x",
        "find . -exec rm x",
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
    ] {
        assert!(is_risky(text), "{text}");
    }
    for text in ["node build.mjs", "python x.py", "firmware --check", "npx vitest run"] {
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
