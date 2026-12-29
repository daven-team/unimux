---
name: api-design
description: Designs an interface that other programs call, with clear names, useful errors and changes that break nobody. Use when adding or changing an endpoint, a public function, an event or a file format that others rely on.
---

# Designing an API

Once somebody uses it, you can only add to it. So decide slowly, and from the side of the caller.

## 1. Write the calls first

Before any code write three calls as a user of the interface would: the usual one, an odd one, one that fails. If the example needs a comment to be understood, a name or the shape is wrong. Agree on these three with the user.

## 2. Names and shape

- Take words from the world of the caller, not from your tables. One word for one thing. Do as the neighbouring calls do, even where you would do it otherwise.
- Put the unit into the name: `timeout_ms`. Times carry their zone.
- Lists have a limit from the first day, a way to the next part and a fixed order.
- A yes or no that may become three things is a word from the start: `"status": "active"`.
- Missing, empty and zero are different. Say what each one means.
- Identifiers are text. Money is a whole number of the smallest unit, with its currency.
- Leave out what nobody asked for. Adding it later is easy.

## 3. Errors

An error says what was wrong, where, and what the caller can do:

```json
{ "code": "date_in_past", "message": "The start date is in the past.", "field": "start_date" }
```

- Programs read `code`, so it never changes. People read `message`, so it may.
- Keep apart: a mistake of the caller, not allowed, not there, a conflict, too many calls (say when to try again), our own fault.
- Report all wrong fields at once.
- Never show a query, a path or a stack trace.

## 4. Calls come twice

Networks fail after the work was done. Reading or deleting twice does no harm. For creating and paying, take a key from the caller and answer the same key with the same result. Long work answers at once with a place to ask how it goes.

## 5. Changing it

**Safe**: a new call, a new optional parameter that keeps the old behaviour when it is missing, a new field in an answer, if the documentation always said that unknown fields are ignored.

**Breaks somebody**: removing or renaming, a new required field, a narrower rule, another type, default, order or error code, a new value in a list that callers decide by.

For a change that breaks, put the new way beside the old one, say until when the old one works, find out who still uses it, and only then remove it.

## 6. Before it goes out

- Who may call it, and may this caller see this one record? Check it on every call.
- Limits for size, number and time.
- Can somebody use it with nothing but the documentation?
- One test holds the shape of the answers, so that a change is noticed.

## Hand over

The three calls with their answers, a table of the fields (name, type, required, meaning), the errors, and what you left open on purpose.
