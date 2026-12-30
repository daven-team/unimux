---
name: sheet-cleanup
description: Cleans up a spreadsheet or a CSV file with gaps, duplicates and mixed formats, loses nothing on the way and records every change. Use when a table has to be repaired, merged with another one or prepared for counting or an import.
---

# Tidying a sheet

The original stays as it is. Work on a copy, and change it by rules that can be repeated, with a script or with formulas, never cell by cell by hand.

## 1. Look

Tell the user what is there before you change anything:

- How many sheets, rows and columns? What does one row stand for: an order, a person, a month?
- For each column: the kind of value, empty cells, how many different values, the smallest, the largest, three examples.
- What is no table: titles above the head, totals between the rows, merged cells, colours that mean something, two facts in one cell, hidden rows.
- The encoding, the separator and the decimal mark of a CSV file.

## 2. Make it a table

One line with names on top, one row for one thing, one fact in a column. Totals go, because they can be worked out again. Merged cells are filled down. A colour that means something becomes a column.

## 3. Repair, column by column

- **Spaces**: around the words, doubled, invisible.
- **Spellings**: list all values with their number and propose which belong together. The user says yes; similar is not the same.
- **Dates**: one form, year-month-day. Is 03/04 in March or in April? A row with a day above 12 tells, but only for the rows of the same source. If the source is unknown or both orders occur, ask.
- **Numbers**: one decimal mark, nothing between thousands, units and currencies in a column of their own.
- **Codes**: phone, postal code, account and article numbers are text. Spreadsheet programs eat their leading zeros and round long ones, so read them as text from the beginning.
- **Gaps**: an empty cell, 0, "-" and "n/a" may mean four things. Never fill a gap with an average or a zero.
- **Formulas**: a cell from outside that begins with `=`, `+` or `@` may run when the file is opened. Keep it as text.

## 4. Duplicates

Agree with the user on what makes two rows the same. Rows equal in every column, a unique number included, are one: keep one. Without such a number show them with their count and ask, because two equal orders on one day may be two orders. Where only the key is the same, show both and do not choose.

## 5. Check

- Rows before, minus rows removed, are the rows after.
- The sums of the number columns are the same as before, or you can explain the difference.
- No cell became empty that had a value. What could not be read stands in a list.
- Compare ten rows with the original, picked at random.

## Hand over

- the clean file under a new name, beside the original,
- the list of changes: the rule, the column, how many rows, one example,
- the rows the user has to decide about,
- the script or the formulas, if such a file will come again.

Do not upload the file or pass it to another service. What you read goes to the model you run on, so look at the columns and rows you need and let the script do the rest. In examples and messages a made-up row does the job of a real person.
