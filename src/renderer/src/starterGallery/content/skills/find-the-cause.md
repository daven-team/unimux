---
name: find-the-cause
description: Finds the cause of a bug step by step, from the symptom to the line that makes it happen, with evidence instead of guesses. Use when something fails, gives a wrong result or breaks only sometimes and nobody knows why yet.
---

# From the symptom to the cause

A repair without a cause moves the problem somewhere else. Do these steps in order; most lost hours come from starting with step 4.

## 1. Write down the symptom

What was done, what should have happened, what happened instead, with the exact message and the real values. "It does not work" is no symptom. Note since when, and whether it happens every time.

## 2. Make it happen on demand

Find the shortest way to make it fail: a test or one command. Then leave out data, settings and steps until it stops failing. The last thing you took out matters. If it fails only sometimes, run it in a loop and note how often. That rate shows later whether the repair works.

## 3. Halve the space

Do not read everything. Ask the question whose answer rules out half:

- **Time**: which version still worked? `git bisect` finds the change.
- **Way**: is the value still right in the middle of its way? Look there, not at the ends.
- **Data**: does one half of the input fail alone?
- **Place**: does it fail in a clean copy, on another machine, for another user?

## 4. Make a claim and try to break it

Write "X happens because Y. Then Z must be true as well", and go and look at Z. One claim, one change, one result:

| Claim | Test | Result |
| --- | --- | --- |
| The cache returns the old price | cache turned off | still wrong, so it is not the cache |

A claim that turned out wrong is progress, if it is written down.

## 5. Ask why once more

The empty value is not the cause. Who should have set it, and why did nobody notice? Stop where one change prevents the whole kind of mistake and not only this case.

## You have it when

- you can switch the failure on and off with it alone,
- it explains every part of the symptom, also the odd one ("only on Mondays"),
- it explains why it worked before, or works elsewhere.

If one of these is missing, there is a second cause, or you found a coincidence.

## Traps

- The last change is a suspect, not the culprit.
- The loudest message in a log is often a consequence. Look for the first one.
- "That cannot be" deserves a look before anything else: does the file you edit really run? Is the build new?
- A repair that works for unknown reasons is none. Take it out and see the failure return.
- A retry, a delay or a catch for everything hides a cause; it does not remove it.

## Hand over

The cause in two sentences, the evidence, the smallest repair, a test that fails without it, and the other places with the same mistake.
