---
name: accessibility-check
description: Checks whether a page or an app can be used with the keyboard, with a screen reader, with large text and with weak sight, and says how to repair what fails. Use when building or reviewing an interface, or when somebody asks about accessibility, contrast or keyboard use.
---

# Can everybody use it?

An automatic checker finds only a part of the problems. Run it if the project has one, then do the rest by hand; for one screen that takes minutes.

## 1. Put the mouse away

- Tab reaches every control, in the order one reads, and nothing else. A menu, a tab list or a group of options is one stop, and arrows move inside it.
- You always see where you are. A focus line that was removed without another in its place is an error.
- Enter and Space press, Escape closes what lies on top.
- A dialog takes the focus, keeps it, and gives it back to where it came from.
- Nothing works only by hovering or dragging.

## 2. Listen to it

Use a screen reader, or read the accessibility tree of the browser:

- Every control says its name, its kind and its state: "Sound, switch, on". An icon without a name is just "button".
- The name contains the words one sees.
- One main heading, the others in order below it, and the main regions marked.
- The text of a picture says what the picture is there for. Decoration stays silent.
- A field has a real label; grey text inside it does not count. An error stands at its field and is tied to it.
- What changes without a new page, such as "saved" or "3 results", is announced once.

## 3. Look at it

- Contrast: 4.5 to 1 for text, 3 to 1 for large text, icons, edges of fields and the focus line. In both themes, and for the grey words too.
- At 200 percent, and in a window 320 pixels wide, nothing is cut off and nobody scrolls sideways to read.
- Next to every colour that says something stands a word, a shape or a line.
- Places to press are at least 24 by 24 pixels.
- Whoever asked the system for less motion gets less. What moves by itself can be stopped. Nothing flashes more than three times a second.

## 4. Understand it

Buttons say what they do. Links make sense when read alone, so no "click here". Errors say what to do next, and what was typed stays. The language of the page is set.

## Repair

Take the real element first: `button`, `a`, `label`, `select`, `dialog`. It brings keys, kind and state with it. A `div` that can be clicked has to be given all of that by hand. Add ARIA only where no element does the job; wrong ARIA is worse than none.

## Report

Sort by what a person cannot do: **blocks** a task, **makes it hard**, **small**. For each finding give the place, who it hits, how to repeat it ("Tab to the price, press Enter") and the repair.

Say what you tested with and what you did not. Do not claim that a standard is met; this check cannot show that.
