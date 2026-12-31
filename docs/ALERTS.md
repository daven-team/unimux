# Status, alerts and AI accounts

## Status

Every cell, tab and project shows a live status: ◐ working, ● waiting for you.

A Claude cell whose agent started a dynamic workflow stays ◐ working while Claude Code waits for it (also when the workflow is quiet for hours). It turns ● waiting for you, with one alert, when Claude's next turn ends without a running workflow, or right away when the agent asks you something or the turn fails. A workflow that is never reported as ending turns the cell to waiting for you silently after 6 hours.

A turn that ends with a limit or an error is shown in red instead of "waiting for you": **limit reached** for a rate limit (Claude) or "You've hit your usage limit" (Codex), **error** for any other failure.

## Alerts

Claude and Codex cells raise a desktop notification and a sound for three events:

- **Done**: the agent ended its turn ("Done: Reviewer · Worked for 4 min"),
- **Need you**: it asks for a permission or has a question, in the same words as the cell ("Reviewer: Needs approval: a command"),
- **Error**: the turn ended with an API error such as a rate limit, shown with a readable reason.

A shell cell raises one only for a command that ran for 30 seconds or more and ended while you did not see the cell: **Done** with its time, or **Error** with its exit code ("Tests: exit code 1 · Worked for 4 min"). It needs a shell that marks its commands (PowerShell, bash, zsh), and a command you stopped with Ctrl+C is quiet. The header of the cell shows the same until you look at it.

Click a notification to jump to the cell.

**Settings > Notifications > Sound pack** sets the sounds of all three events at once from a pack: a folder with a `manifest.json` in the format of the Claude Code plugin dding-dong. The packs in `~/.config/dding-dong/packs` are listed, **Choose folder...** takes one from anywhere, and the files stay where they are. When dding-dong itself runs too, Claude Code sounds twice: turn one of them off.

**Settings > Notifications** gives each event its own notification switch and sound: one of eight built-in synthesized presets (the default is a soft ding-dong), the system sound, your own file (wav, mp3, ogg, m4a, aac or flac, up to 5 MB) or off. A sound plays as soon as you choose it. There is also a volume slider and quiet hours (they may wrap past midnight). The main switch and the quiet hours also hold for the notifications of automations (a step that notifies included) and of agents that ask you something. A click opens the chat, the automation or its run; it never approves anything.

Rules:

- Desktop notifications are always silent: the app plays the sound you chose, so you never hear a double ding.
- Alerts stay silent while you look at the cell in the active window, and never fire for restored sessions or a cell that merely went quiet.
- One alert per turn: minimizing and restoring the window, switching tabs or waking the computer never makes an agent that already reported alert again.
- **Mute alerts of this cell** in the cell menu silences one cell (its status is still shown).
- The saved alert settings take precedence over the notification and sound settings of earlier versions, which are only read when no alert settings exist yet.

## How Claude Code reports a turn

Claude cells get per-cell hooks through `--settings` (your own `settings.json` is never touched) that post to the app's local hook server. The form follows the detected `claude --version`: Claude Code 2.1.63 and newer posts the hook payloads itself (`http` hooks, the token in a header), and 2.1.78 and newer also report permission requests, tool names, compaction and elicitations precisely; SessionStart, older versions and an unknown version use a `curl` command instead. The tool hooks (PreToolUse, PostToolUse, SubagentStop) only say "still working" and never hold up a tool call. Every `curl` request bypasses a configured HTTP proxy (`--noproxy '*'`), the same as the Codex hook, so a corporate proxy cannot swallow the status.

## How Codex reports a turn

Codex cells are launched with a per-process `notify` hook (never written to your `config.toml`): when a turn completes, Codex calls `curl` against the app's local hook server. That gives an exact end of turn and the exact conversation id, so several Codex cells in one folder each resume their own conversation after a restart. It replaces a `notify` program you may have configured, for these cells only. If the hook never reports (an old Codex), the cell falls back to the activity heuristic.

A notify only starts a turn end: it counts once the cell has been quiet for about 2.5 s, so a sub-agent finishing mid-turn never raises a false "finished" alert or binds the wrong conversation. The conversation is stored after its first committed turn end and confirmed after the second.

The hook address (a per-run token plus a per-start nonce) is part of the launch command typed into the cell's shell, so it can appear in that shell's history. It only lets a local process fake status events of a cell and is useless after the app quits.

## Accounts & limits

The limits are the rings at the bottom of the left rail: the mark of each provider that reports them, in two rings. The outer one is what is left of the long window (7 days), the inner one of the short window (5 hours); a provider with one window has one ring. Each ring is green, turns to the warning colour under 30% left and to red under 10%, and is empty and grey while a reading is missing. Of several weekly limits the one with the least left counts. Providers that do not fit share one place, which shows the one with the least left, and a badge says that an account needs you.

Point at the rings for the limits of all accounts of the provider, with the time of every reset, the plan, extra usage and credits; a click keeps this card open until you click beside it, press Esc or click the rings again, and from the keyboard Enter or the right arrow goes into it. It also adds an account, switches to another one and refreshes the readings. Switching by itself is **Switch accounts when a limit runs out** in the settings below. The button with the bars at its top right opens the Usage page.

The thin line on a bar is an even pace: what would be left now if you used the limit evenly until its reset. Point at the bar for how far you are from it. There is no line while the length of the limit or its reset is not known, or while the number is old.

Every Claude account the app knows has exactly one card there, with its actions in the **...** menu; the one signed in to Claude Code is marked **in use**. Accounts are identified by their Anthropic account and organization ids, the e-mail is only a label.

- **Signed in somewhere else.** When another account-switching tool or `claude /login` switches the Claude Code sign-in, the app notices it within about 20 seconds while the limit rings are on and the window is visible (otherwise at the next read of the limits): the new account gets its card (or is added), the account that left keeps its card with a note, and the app never renews a copy of a sign-in that another tool may hold. A second copy of the same account is set aside instead of shown twice, and nothing is deleted without asking.
- **Switch** saves the current main sign-in on its card first and then writes the selected account into Claude Code, holding Claude Code's own lock files so neither Claude Code nor another account-switching tool can write at the same moment. Open Claude sessions normally pick up the new sign-in on their next message (a session that does not can be restarted or resumed).
- **Sign in again** on a saved card only renews the account of that card: if the browser signs in a different account, nothing is changed and you can add that account as a new one. On the card **in use** it signs Claude Code in again: whichever account the browser signs in becomes the main account, and the previous main sign-in is saved on its card first.
- **Sign-in problems look alike.** An expired sign-in and a card refused with **Access denied (HTTP 403)** both show one line, **Sign in again** and **Remove account** in the card's menu, without old numbers. In the last week of a stored Claude login the card says how long it has left ("Sign in again within 5 d 12 h").
- **Subscriptions.** After a 403 the app asks the account's profile once: a lapsed plan shows **Subscription expired** (checked again every 6 hours, never a switch target), an unpaid one **Subscription unpaid** with a **Pay** button that opens the overdue invoice on claude.ai. The plan badge follows the profile (Pro, Max 5x, Max 20x, Team, Enterprise, Free and others).
- **Readings.** The limits of each account are read at most every 3 minutes, with the app's own client name, and a rate limit is always waited out (with a safety margin). When a reset passes while a card could not be read again, it shows "?" instead of 0%. **Copy diagnostics** in a card's menu gives the HTTP answer of the latest read, the next regular read and the subscription state.
- **Accounts that share an e-mail** (a personal plan and a Team, for example) show the organization name next to the e-mail.
- The app never renews a copy of a sign-in that another account-switching tool also holds (every card such a tool lists whose sign-in came from Claude Code), because renewing it would invalidate that tool's copy, and it never renews a saved copy whose refresh token Claude Code itself holds right now. **Switch** still works for such a card while its copy is fresh: only the files are moved, without contacting the sign-in server. When the copy would need renewing, the app says so: switch to that account with the other tool, or sign in to it again here.
- **Renew this copy in unimux** on such a card (its menu, or the button under its note) tells the app that the copy is its own sign-in, after a confirmation: from then on the app renews it itself. This is safe if you signed in to that account in unimux; a copy that came from switching accounts in an older version may leave the other tool without a working token for that account, and you sign in there once. Sign in again stays available on every card.

If a swap is interrupted, the app keeps an emergency copy, blocks further swaps and asks you to check both accounts. After you clear the warning, sign in again to any account that stopped working (a Claude sign-in is always possible again). When the app could not finish the recovery itself and the swap may already have written the new sign-in, clearing the warning marks the outgoing account as switched out, and its card keeps its own saved sign-in: the app does not copy the Claude Code sign-in onto it until that sign-in changes or you sign in to the card again.

Not available on macOS, where Claude keeps its login in the Keychain (saved accounts cannot be added there either).

**Settings > Providers and accounts**, under **Accounts & limits**, has **Switch accounts when a limit runs out**, whether unimux asks before it switches, and the warning when little is left. **Advanced** there holds the rest: the line of the 5-hour and the 7-day window, which account to switch to, returning to the primary account, the pause between switches, the notification when a limit is available again and the limit rings. Every line is the percent that is left, a slider moved with the mouse, the arrow keys (1 %) or Page Up / Page Down (10 %). The warnings are notifications, so the main switch and the quiet hours of Notifications still apply to them; the switcher is not silenced by them.

How the switcher picks and leaves accounts:

- **Account choice**: the saved account with the most room (the default) or the one whose weekly limit resets soonest, so quota that would expire anyway is used first. Accounts over a threshold are never picked, and accounts without a 5-hour window are judged on their weekly window alone.
- **When every account is over its line**, the switcher moves from an exhausted main account to the one with the most room left (at least 3 points); in "Ask" mode it offers it.
- **A main account that does not work** (an expired subscription, limits refused for over half an hour, or limits that cannot be read for more than 5 minutes because of rate limiting) is left for an account with room, and the switcher comes back once the main account reads again.
- **Sessions continue after a switch.** When Claude Code stops its automatic continue because the login changed, unimux sends `continue` to that session once the new account is signed in and has room and the session sits idle at an empty prompt, whoever switched the account. At most once per stop; turn it off in **Settings > Providers and accounts**, under **Accounts & limits**.
