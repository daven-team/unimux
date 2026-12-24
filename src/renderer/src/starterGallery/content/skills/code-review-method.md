---
name: code-review-method
description: A method for reviewing a code change step by step, with what to check in each pass and how to tell a real finding from noise. Use when asked to review a diff, a branch, a pull request or your own work before a commit.
---

# Reviewing a code change

Read a change several times with one question in mind each time. Looking for everything at once finds the easy things and misses the expensive ones.

## Pass 1: does it do the right thing?

- Put the goal of the change into one sentence. If you cannot, ask before you go on.
- Compare the goal with what the code does. Is something missing? Is something in it that does not belong to the goal?
- Would a much smaller change reach the same goal? Say so now, before the details.

## Pass 2: is it correct?

Go through each changed function with real values:

- **Edges**: empty, one, many, the last element, zero, negative, very long, missing, duplicated, text in another language, another time zone.
- **Errors**: what happens when the call fails half way? Is something left open, locked or half written? Is the error shown or swallowed?
- **Order and time**: two calls at once, a late answer after a newer one, a cancelled operation, a second click.
- **State**: is everything that depends on the changed value updated too: caches, indexes, copies, other windows?
- **Conditions**: for each new `if`, name the case that takes the other way and check that it is handled.

## Pass 3: does it fit what is around it?

- Search for every caller of a function whose signature, result or meaning changed.
- Search for the other places that need the same change: another platform, another provider, a second copy of the list, the documentation, translations.
- Data that is stored or sent: can the new code read what the old version wrote? What does the old version do with what the new one writes?
- Is there already a helper in the project that does this?

## Pass 4: can it hurt somebody?

- Input from outside that reaches a query, a command, a path or a page.
- A new action without a check of who asks.
- Secrets or personal data in logs, messages, tests or fixtures.
- Work that grows with the size of the data on a path that runs often.

## Pass 5: is it protected?

- Which test fails if this change is taken out? If none, name the behaviour that needs one.
- Do the changed tests still check something, or were they only adjusted until they passed?

## Is it a finding?

Keep a remark only if you can finish this sentence: "When ..., then ..., and that is bad because ...". If you cannot fill in the first part with something that can really happen, drop it or turn it into a question.

Before you write it down, look for the code that would prove you wrong. Say how sure you are when a doubt is left.

## Writing it up

- One finding, one place, one fix. The same mistake in five places is one finding with five places.
- Order by damage, not by the order of the files.
- Separate what has to be fixed now from what can wait.
- Talk about the code, not the author. Ask when you do not know the reason.
- If all is well, say what you checked. "No findings" without it says nothing.
