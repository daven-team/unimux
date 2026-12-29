---
name: release-notes
description: Writes release notes that tell users what they gain, what works differently and what they have to do, in the place of a list of commits. Use when preparing the notes of a version, an entry of a changelog or the announcement of an update.
---

# Release notes people read

A reader asks three things. What is in it for me? Does something change that I am used to? Do I have to do anything? Write only what answers one of them.

## 1. Collect

- Everything between the last tag and now: `git log <last tag>..HEAD`, merged pull requests, closed issues.
- A commit message is a hint, not the truth. Look at the change where you cannot tell what a user sees.
- Leave out what came and went between two releases.
- Read the last two notes and take over their form, tone, length and language.

## 2. Sort

Would a user notice it? If not, it stays out: tests, tidying up, tools. Five commits about one thing are one line. Order by weight:

1. what needs action,
2. new,
3. better,
4. repaired.

## 3. Write

- From the side of the user: "Archived chats can be searched now", not "Add index for archive".
- For a repair name what went wrong, so that those it hit recognise it: "Export no longer drops the last row when a filter is on."
- Say where it is: Settings, Appearance.
- If a habit changes, say so, and how to get the old way back, or that there is none.
- One or two sentences to a point. No "various fixes", no joy about ourselves, no ticket numbers in front.

```markdown
# 2.4.0 - Search everywhere

**Before you update**: <only if something has to be done>

## New

- **Search in the archive.** Archived chats are found too, with their date beside them.

## Better

## Repaired
```

A heading with nothing under it goes.

## 4. What must not be missing

- Steps before or after the update, removed things, changed file formats, a newer system that is needed now.
- A security repair: that there is one and that people should update soon. Not how the hole is used.
- Known problems, honestly.
- Thanks to people from outside, if the project does that.

## 5. Check

- Try every "you can now" in this version: is it there, at that place, under that name?
- Search the changes for removed options, renamed settings and the word "breaking".
- Would somebody understand it who has never seen the code?
- Version, date and links are right.

## Hand over

Show the notes to the user together with the changes you left out, in one line each, so that nothing important is missing. Publishing them, on any page, needs a yes.
