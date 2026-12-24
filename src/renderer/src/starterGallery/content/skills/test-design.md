---
name: test-design
description: Chooses which cases are worth a test and which are not, from normal use through edges to failures, and turns them into a short list before any test is written. Use when planning tests, adding tests to existing code or judging whether a change is tested well enough.
---

# Choosing what to test

Decide on the cases before you write the first test. A list of ten lines is quick to discuss; fifty finished tests are not.

## 1. Write down the promises

For the function, screen or command under test, finish these sentences:

- Given ..., it returns or shows ...
- It refuses ... with ...
- It changes ... and nothing else.
- It never ...

Each promise needs at least one test. If you cannot tell what is promised, ask; do not take what the code happens to do as the rule.

## 2. Find the cases

Go through the inputs and pick what applies:

- **Amount**: none, one, two, many, exactly the limit, one above it.
- **Values**: zero, negative, the largest, a fraction, empty text, only spaces, very long text, letters outside English, quotes and line breaks.
- **Missing or odd**: absent, null, wrong type, duplicate, wrong order, an old format.
- **Time**: midnight, end of month, change of the clock, another time zone, expired a moment ago.
- **State**: first use, second call, after an error, after a cancel, two at once.
- **Outside**: no network, slow answer, half an answer, no permission, disk full, file already there.

Cases that go through the same code for the same reason count as one. Take one of them, best the one at the border.

## 3. Choose

Ask two questions about each case: how likely is a mistake here, and how bad would it be?

- Likely or bad: test it.
- A bug that already happened: always test it.
- Neither: leave it out and say so.

Pay more attention to conditions, calculations, conversions, permissions and saved data, and less to code that only passes a value on.

## 4. Pick the level

Use the lowest level that can show the mistake:

- one function: calculations and rules,
- several parts together: saving, reading, talking to each other,
- the whole program: a few main paths that must never break.

If a test needs more than a handful of stand-ins, it is on the wrong level, or the code does too much in one place.

## 5. Make each test able to fail

- One reason to fail per test.
- The name gives the condition and the result: `keeps the draft when sending fails`.
- The expected value is written out in the test, not computed by the same code.
- See every test fail once, for the right reason.

## The list

Give the user a table before you write:

| Case | Expected | Why it matters |
| --- | --- | --- |
| two saves at once | the later one wins, no half file | users lost settings this way |

Under it, write one line about what you leave out and why.
