---
name: safe-refactor
description: Changes the structure of code in small steps without changing what it does, with a check after every step. Use when code should be split, renamed, moved or simplified, or when a change needs some tidying up first.
---

# Rebuilding without breaking

The shape changes, the behaviour stays. Once both change together, nobody can tell a mistake from an intention. So keep them in separate commits.

## Before you start

1. Put the goal into one sentence: "All price rules in one place, so that a new one is one line." "Cleaner" is no goal, and without a goal there is no end.
2. List what must stay: results, also the odd ones, messages other people search for, order, public names, file formats, speed where it counts.
3. Check the net. Would a test notice a mistake? If not, write a few that record what the code does today, even where that looks wrong.
4. Begin with everything committed and every check green.

## Small steps

Take the smallest step that leaves everything working: rename, extract, move, inline, replace a copy with a call. After each one run the type check and the tests, and keep a point to return to. A step that touches more than about ten files is several steps, unless a tool does the renaming.

To change something that many places call:

1. put the new way beside the old one,
2. move the callers over, one after another,
3. remove the old way when a search finds no caller left.

## Rules

- Moving and changing are two steps. A block that moved is the same block, so that a reader has to check only the move.
- Rename with the tools of the language, then search for the name as plain text: strings, settings, documents, templates.
- Leave lines alone that have nothing to do with the goal, and their formatting too.
- Two similar places may stay two. Three are a pattern.
- Do not build for a case that does not exist.
- When you find a bug, write it down and ask. Its repair is a commit of its own.
- Not in code somebody else is changing now, and not on the day before a release.

## When it goes wrong

If the tests are red and you do not know why, go back to the last green point and take half the step. That is quicker than repairing.

## Check at the end

- The tests are the same ones as before, and none became weaker.
- Read the whole difference: does every line serve the goal?
- Run one real example through the old and the new version and compare the output.
- Is there less code, or is it easier to follow? If neither, say so and throw the attempt away. That is a result too.

## Hand over

What went where, what stayed as it was on purpose, and what you noticed on the way but did not touch.
