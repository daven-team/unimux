---
name: commit-message
description: Splits work into sensible commits and writes messages that explain why a change was made, in the style of the project. Use when asked to commit, to write a commit message or to tidy up changes before a commit.
---

# Commits and their messages

A commit message is read months later by somebody who asks "why is this here?". The diff shows what changed. The message has to tell the rest.

## Look before you commit

1. Run `git status` and read `git diff` and `git diff --staged`. Know every line that goes in.
2. Read the last ten to twenty messages with `git log --oneline` and the rules of the project. Take over their form: prefixes, language, length, issue numbers, trailers. The rules below are for a project without its own.
3. Take out what does not belong: debug output, commented code, local settings, large generated files, secrets. If a secret is in the change, stop and tell the user.
4. Leave changes you did not make alone. Ask if you do not know whose they are.

## One commit, one reason

Split when the message would need the word "and". Typical cuts:

- renaming or moving, apart from a change of behaviour,
- formatting, apart from everything else,
- a fix, apart from the feature during which it was found.

Each commit should build and pass its tests on its own. Stage by name (`git add <file>`), not everything at once. When one file holds two changes and splitting it is risky, keep them together and name both.

## The message

```
<type or area>: <what the change does, up to about 70 characters>

<Why it was needed: the problem before the change, for whom, and when.
What is different now, if the diff does not make it obvious. A decision that may
look strange, and its reason. What to watch out for.>

<Issue number, breaking change, trailers the project uses>
```

- **First line**: finish the sentence "This commit will ...". "Keep the selected tab after a restart", not "fixed tabs" and not "changes in tabs.ts".
- **Body**: leave it out for a change that explains itself. Write it when the reason is not visible in the code.
- Do not retell the diff file by file.
- Say what is known and what is assumed: "the crash reports point to ..." is honest, "fixes the crash" needs a proof.
- Name a breaking change with what the reader has to do.

## Commit

- Commit only when the user asked for it. If they asked for a message, give them the message.
- Never skip a hook that fails and never amend or rewrite a commit that was already pushed, unless the user says so.
- After the commit run `git status` and report the hash, the first line and what is left uncommitted.
