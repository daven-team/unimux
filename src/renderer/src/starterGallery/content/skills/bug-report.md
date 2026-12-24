---
name: bug-report
description: Writes a bug report that another person can act on without asking back, with steps that were checked, the expected and the actual result, and evidence. Use when a bug has to be reported, handed over or written into an issue tracker.
---

# Writing a bug report

A good report lets somebody who was not there see the bug on their own machine. Collect first, write second.

## Collect

1. **Look for an existing report.** Search the tracker for the message and for the affected feature. Add to a report that exists instead of opening a second one.
2. **Reproduce it from a clean start.** Follow your own steps once more, exactly as you will write them down. Leave out each step that turns out not to matter.
3. **Find the borders.** Does it happen always or sometimes (how many times out of ten)? With other data? In the previous version? On another system?
4. **Take the evidence.** The full message, the part of the log around it, a picture if it is about how something looks. Note the time.
5. **Note the environment.** The version of the program, the system, and settings that differ from the default.

If you cannot reproduce it, write that in the first line. Such a report is still useful, but it must not look like a sure thing.

## Remove what must not get out

Go through logs, pictures and files before you attach them. Take out keys, tokens, passwords, names of customers, private addresses and internal paths. Put `<removed>` in their place, so that the reader knows something was there.

## Write

Use the template of the project if there is one. Otherwise:

```markdown
# <What fails, where, under what condition>

<One or two sentences: what happens and who it hurts.>

## Steps

1. ...
2. ...

## Expected

...

## Actual

...

## How often

Always / 3 of 10 times / once

## Environment

- Version:
- System:

## Evidence

<message, log, picture>

## What I know so far

<Facts first. Mark a theory as a theory.>
```

- **Title**: names the symptom so that somebody with the same problem finds it. "Export to CSV drops the last row when the filter is on", not "Export broken".
- **Steps**: one action each, with the real values. Say where to begin.
- **Expected**: what should happen, with the source if it is not obvious (documentation, earlier version).
- **What I know so far**: the version that still worked, the suspected change, the file and line. This saves the most time, as long as facts and guesses stay apart.
- Report one bug at a time. If you find two, write two reports and link them.

## Before you send it

- Can somebody follow the steps without asking you anything?
- Is the severity honest? Data loss, a crash and a crooked icon are different things.
- Show the text to the user and wait for their yes before you create anything in a tracker that other people read.
