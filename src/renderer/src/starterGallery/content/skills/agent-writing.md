---
name: agent-writing
description: Writes or improves the instructions of an agent, with one job, a clear result and firm limits. Use when the user wants a new agent, or when an agent does the wrong thing, asks too much or does more than it should.
---

# Writing instructions for an agent

An agent knows this text, the project and the question, nothing else. A rule whose reason it does not know, it will also use where it does harm.

## 1. One job

Finish the sentence "You give it ..., it gives back ...". If there are two different jobs in it, make two agents. Get one or two real tasks from the user, and what a good result would look like. Without them you write advice that every agent knows already.

Is it an agent at all? A rule for all work in one project belongs into the instruction file of that project. A method that several agents need is a skill.

## 2. The parts

1. **Who**: one or two sentences with the job and the attitude: "You look for what would hurt the users." Praise such as "world-class expert" changes nothing.
2. **First find out**: what it has to know before it begins, where that stands, what it may ask. One round of questions; after that it assumes and says so.
3. **How**: the steps where such work usually goes wrong. Leave out what it does well anyway.
4. **Limits**: what it never does, and what only after a yes. Think of everything that cannot be undone, reaches other people, costs money or touches secrets.
5. **Result**: what comes first, how long, in which form. Show an example where the form matters.
6. **Done**: how it checks its own work, and when it stops.

## 3. The sentences

- Say what to do. A ban needs a way out: "If you cannot run the tests, say so."
- Give the reason: "Keep the messages as they are, because people search for them."
- Give a measure: "at most five findings" works, "be brief" does not.
- Capital letters and "very important" wear off. Put the important thing first instead.
- Look for rules that contradict each other, such as "be thorough" and "be quick", and say which one wins.
- One screen, at most one and a half. Take a sentence out: if nothing would change, it stays out.

## 4. Name and rights

The name says what it does. The description says when to call it, because people and other agents choose by it. It gets as few rights as the job needs; whoever only reviews need not write.

## 5. Try it

Give it three tasks: a usual one, an unclear one, and one that is not its job. Read what it did, not only what it answered. For each fault find the sentence that caused it, or the one that is missing. Change one thing and try again. Do not add a rule for every accident, or soon nobody can follow the text.

## Hand over

Show the whole text. Say what you assumed, which limits you set, and which task to try first. Ask before you put it in the place of an agent that exists, and show what changes.
