---
name: skill-writing
description: Writes a new agent skill, or improves one, so that agents load it at the right moment and can follow it. Use when the user wants to turn a repeated instruction, a checklist or a way of working into a SKILL.md.
---

# Writing a skill

A skill is a folder with a file named `SKILL.md`. An agent always sees the name and the description of every skill. It reads the rest only when the description matches the task. So the description decides whether the skill is used at all, and the body decides whether it helps.

## 1. Is it a skill?

Make a skill when the same explanation was needed at least twice, when a task has steps that agents get wrong, or when there is knowledge they cannot find in the code.

- A rule for every task in one project belongs into the instruction file of the project (CLAUDE.md, AGENTS.md).
- A role with its own rights and way of working is an agent.
- Something that must happen every time without exception belongs into a script or a hook.

## 2. Ask for the real case

Get one or two real examples from the user: what they asked for, what the agent did wrong, what a good result looks like. Without an example you will write general advice that the agent knows already.

## 3. The head of the file

```markdown
---
name: invoice-import
description: Imports supplier invoices from PDF into the accounting tables and checks the totals. Use when the user gives an invoice or asks to import, check or correct one.
---
```

- `name`: lower case letters, digits and single hyphens, at most 64 characters, the same as the name of the folder.
- `description`: at most 1,024 characters. First what the skill does, then "Use when ..." with the words a user would really type. Write it in the third person. Too narrow, and it is never loaded; too wide, and it gets in the way of other tasks.

## 4. The body

- Write for a capable colleague who does not know this one subject. Leave out what every agent knows.
- Say what to do, in the order it is done. Give the reason for a rule that looks odd; an agent that knows the reason decides better in a case you did not think of.
- Give exact commands, names and formats where a variation breaks something. Leave freedom where several ways are fine.
- Show one good example instead of three descriptions.
- Say how to check the result, and when to stop and ask the user.
- Name the known traps: what looks right and is wrong.
- Stay well under 500 lines. Move long tables, rarely needed details and templates into files next to `SKILL.md` (`references/`, `assets/`) and say when to read each one. Put steps that must run in exactly the same way into `scripts/`.
- No secrets, no paths of one computer, nothing that is out of date next month.

## 5. Try it

1. Take a real task and give it to an agent in a new conversation without naming the skill. Was it loaded? If not, change the description, not the body.
2. Read what the agent did. A step it skipped was unclear or seemed unimportant; a step it did needlessly should go.
3. Try a task that is close but not meant. The skill should stay out of it.
4. Change one thing and try again.

## Report

Show the user the finished text, where it will be saved and for which tasks it will load. Ask before you replace a skill that exists; show what changes.
