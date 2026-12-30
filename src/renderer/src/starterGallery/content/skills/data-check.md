---
name: data-check
description: Checks whether data can be trusted for the question at hand, by where it comes from, what is missing, what is counted twice and what changed its meaning. Use when starting to calculate with a new file, table or export, or when a number looks odd.
---

# Can this data be trusted?

Not in general, but for this question. A list that shows a trend well enough may be useless for an invoice.

## 1. Where does it come from?

- Who recorded it, by hand or by machine, and what for? Data collected for another purpose often says nothing about your question.
- When was it exported, and with which filter? Does it end in the middle of a day?
- What does one row mean? Say it in a sentence, then check that the key is really unique.

## 2. Is all of it there?

- Count rows per day, week or month. Holes and steps show imports that did not run.
- A round number of rows, such as 1,000 or 65,536, smells of a limit.
- Count the empty values in each column, and see whether they sit in one period or one group.
- Who cannot be in it at all? People who left, orders that were cancelled, those who never answered.
- Compare one total with a second source.

## 3. Is it there only once?

- Duplicates by the key, and rows that are the same in everything but the key.
- Count the rows after every join. More than before means that sums were multiplied.
- Tests, internal accounts and totals that stand among the rows.

## 4. Does it make sense?

- For each number the smallest, the largest, the middle and the most frequent value. Look out for a negative age, a date in the future, the years 1900 and 1970, 999, a price of 0.
- Mixed units: cents and euros, seconds and milliseconds. A jump by 100 or by 1,000 gives them away.
- Time zones, the change of the clock, the hour at which a day begins.
- Parts that are more than the whole.

## 5. Did the meaning change?

A step from one day to the next is more often a new form, a new rule or a new tool than a new world. Ask what happened that day. Do not compare across the step without saying so.

## 6. The verdict

Give it first, as one of three:

- **Good enough** for this question.
- **With care**: name the limit, and repeat it beside every number you give.
- **Not for this**: say what would be needed instead.

Then what you found:

| Finding | Rows | What it does to the answer | What was done |
| --- | --- | --- | --- |
| orders that stand twice | 214 of 11,900 | revenue too high | counted once |

Say in which direction the number may be wrong and by how much at most: "too low, by up to 5 percent". Never repair anything silently, and never change the source.
