# Updating

An update is never installed without your click. Development builds do not install updates.

A new version shows as a button in the title bar, left of the search. To check manually, click the version at the bottom left of the window, choose **Check for updates** in the menu of the logo, or use **Check for updates** in **Settings > General**. When an update fails, the button says **Update failed** and a click tries again. Where the app cannot replace itself, the button opens the download page. **What's new** is always at the bottom right of the main window and in the **File** menu.

Agent conversations are restored after an update through their CLI resume support; a turn in progress is lost.

## Updating while work is in progress

When you start an update while something is in progress, unimux first lists what would be interrupted, grouped and with the cell names, across the main window and the detached windows: agents at work (also in chats and automations), agents waiting for your answer, cells with queued prompts, files being saved, unsaved files, SFTP transfers, open database transactions, staged table edits and unsaved Redis values, an account switch or sign-in, and the tasks of the agents involved. With nothing in progress the update starts as before.

- **Update when they finish** (the default) waits until no agent works, the queues are sent, saves, transfers and the sign-in have finished and transactions are committed or rolled back, then starts the update by itself (after a few quiet seconds). You can keep working and sending prompts meanwhile; a new turn holds the update again. The title bar shows **Installs when the agents finish** (or, without a working agent, what else it waits for); a click says what it still waits for, the X stops waiting. An agent that waits for your answer holds the update for 3 minutes at most, and the wait gives up after 8 hours.
- **Update now** starts the update at once and cuts off the running turns, transfers and open transactions.
- Unsaved files and staged table edits are kept as drafts over the restart either way; paused prompt queues stay paused.

This question is always asked, also when **Ask before closing working agents** is turned off: that setting is about closing a cell, a grid or the app, while an update restarts everything.

## Modes

There are two modes. A user who had chosen **Automatic** has its switch in **Settings > Advanced > Other changed settings**.

- **Manual** (the default): nothing happens at start; **Settings > General** has the version and a button that looks for a newer one. The app downloads updates in the background; the title bar shows **Update**, the progress of the download and, once it is there, **Install**. A click on **Update** or **Install** opens the update window, which finishes the download if needed, installs and starts the new version; the progress only informs.
- **Automatic**: at start the app shows a short "Checking for updates" window only if the check is slow. When a new version exists it asks "Install now" or "Later" and starts downloading in the background while you decide, so "Install now" goes straight to the installer. "Later", the close button and Escape start the current version, and the button in the title bar installs the update afterwards.

If a newer release appears before the installer starts, the window follows the newest one; once the installer has started, that version finishes and the newer one is offered after the relaunch. With no update, no network or any error the app simply starts.

## How an update is installed

The app reads `latest.json` of the latest GitHub release and downloads the package for your system. While it arrives, the package is checked against its signature (minisign), made with the project's release key whose public half is built into the app; a package that does not match is never installed. The update window, a copy of the app's runtime started outside the install folder, shows the progress, waits until the app has quit, installs and starts the new version.

The window tells the update as a small scene: three plush faces take in the parts of the new logo while they download, the old logo goes when unimux has closed, and they put the new one together while the installer works. The words under it say the same. A download shows its percentage; what the installer has done is an estimate from its files, so it is a line without a number. When something takes long, the window says what it waits for (the faces may fall asleep, one always stays awake), and when an update fails, the parts stay where they were and a button starts unimux. With **reduced motion** in the settings of the system nothing moves, and the picture says the same.

## Windows

The update window runs the downloaded `unimux-Setup-<version>.exe` silently into the folder the app is installed in. Shortcuts, the taskbar pin and the "Open in unimux" entries keep working, and the data in `%APPDATA%\unimux` is never touched.

## macOS

1. The app downloads the `.app.tar.gz` for your processor (Apple Silicon or Intel) into `~/Library/Application Support/unimux/updates/mac`, checks its signature and unpacks it.
2. It verifies the new bundle (version, bundle identifier, executable and `codesign --verify`) and puts it next to the installed app.
3. After you click install and the app has quit, the update window moves the old app aside, puts the new one in its place (restoring the old one if anything fails), removes the quarantine flag and starts the new version.

The log is `updates/mac/update.log`. When an update fails, the previous version starts again and the title bar says so.

The app only replaces itself when it runs from a normal, writable `.app` that belongs to you (for example in **Applications**). From the mounted DMG, a translocated (quarantined) copy, a read-only or administrator-owned location, or when macOS denies the **App Management** permission, the button opens the download page instead and the tooltip says why.
