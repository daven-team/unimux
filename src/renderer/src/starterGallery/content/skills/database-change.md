---
name: database-change
description: Plans and writes changes to a database that lose no data, do not stop the app and can be taken back. Use when adding, renaming or removing columns, tables or indexes, when moving data, or when reviewing a migration.
---

# Changing a database

Code goes back in a minute, data does not. And for a while the old code and the new structure have to live together.

## 1. First find out

- Which database and version, how many rows, how many writes a minute?
- May the app stop: for a night, for minutes, never?
- How does the project run its migrations? One that has run anywhere is never edited again.
- Who else reads these tables: reports, exports, another service?
- Is there a backup that somebody has restored at least once?

## 2. Grow, move, shrink

While the app runs, nothing is renamed or converted in place:

1. **Grow**: add the new column or table so that old code does not notice it.
2. **Write both**: the app fills the old and the new.
3. **Move** the old rows in small batches, in a way that can be stopped and started again. Count before and after.
4. **Read the new** one, and watch it for some days.
5. **Shrink**: stop writing the old one, and remove it in the release after that, once nothing names it.

For a small table, or an app that may stop, one step is fine. Say which case this is.

## 3. What locks or fails

- A required column without a default, on a table that has rows.
- An index on a large table. Most databases have a way to build it without blocking writes; use it.
- A changed type, a new check or foreign key: the whole table is read under a lock. Add the rule for new rows first and check the old ones later, where the database can do that.
- One update over millions of rows. Work in batches.
- A new unique rule while there are duplicates. Search for them first and let the user decide about each kind.
- A column that goes while old code still names it.

Set a short limit for waiting on a lock, or a migration that waits stops everything behind it.

## 4. The way back

Write it together with the change. Where there is none, say so in plain words: a dropped column comes back empty. Then the way back is a copy made before, with its place and its size.

## 5. Try it

On a copy with the real size and the real oddities, never on the live one first. Forward, back, forward again. Measure the time. Start the old version of the app against the new structure as well.

## Ask first

Before anything runs on a database with real data, and once more before each step that cannot be undone. Show the exact statements, the number of rows and the time measured on the copy.

## Hand over

The statements in order, what runs before and what after the release, one query that shows whether it worked, the way back, and what is left to remove later.
