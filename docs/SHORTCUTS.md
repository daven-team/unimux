# Keyboard shortcuts

On macOS, replace **Ctrl** with **Cmd** and **Alt** with **Option**.

These are the defaults. Every one of them can be changed, disabled or restored in **Settings > Shortcuts**: click **Change**, press the new combination, and the app warns when another action already uses it (you can swap them) or when the keys are reserved by the system or the terminal.

| Shortcut | Action |
|---|---|
| `Ctrl+K` / `Ctrl+Shift+P` | Command palette |
| `Ctrl+Shift+A` | Switch between Agent and CLI mode (`Cmd+Shift+A` on macOS) |
| `Ctrl+Shift+T` | New tab with a single terminal |
| `Ctrl+Shift+G` | New grid or grid template |
| `Ctrl+Shift+N` | Add an agent to the current grid |
| `Ctrl+Shift+W` | Close the tab in front: a grid (it goes to History), a file or SFTP. Settings close with their X only |
| `Ctrl+Shift+H` | History of conversations and grids |
| `Ctrl+Shift+M` | Maximize or restore the cell (or double click its header) |
| `Ctrl+Alt+Home` | One large cell and the rest narrow beside it: the focused cell becomes the large one, the same key again gives the grid back |
| `Ctrl+Alt+Backspace` | Go back to the previous cell, across grids and projects |
| `Ctrl+Alt+Insert` | Your own last prompts from every conversation: Enter pastes one into the cell without sending it |
| `Ctrl+1` ... `Ctrl+9` | Focus cell 1 to 9 of the current grid |
| `Ctrl+Alt+Arrows` | Move between cells |
| `Ctrl+Alt+Shift+Arrows` | Swap the focused cell with its neighbour (or drag a cell by its header onto another one) |
| `Ctrl+Tab` / `Ctrl+Shift+Tab` | Recently used tab of the strip (grids of all projects, files, the chat in Agent mode): a tap toggles between the last two, holding `Ctrl` and pressing `Tab` again walks further with a switcher, releasing `Ctrl` switches (also `Ctrl` on macOS). "Next tab" / "Previous tab" in strip order have no key by default and can be bound in Settings |
| `Ctrl+Shift+B` | Show or hide the library, your notes and prompts (`Cmd+Shift+B` on macOS) |
| `Ctrl+Shift+O` | Show or hide the notes of the library |
| `Ctrl+Shift+L` | New note from the selected text (for example a terminal selection) |
| `Ctrl+Shift+E` | Show or hide the left panel |
| `Ctrl+Alt+B` | Show or hide the right panel |
| `Ctrl+Shift+K` | New project folder |
| `Ctrl+Alt+F` | Search every Claude Code and Codex conversation of all projects |
| `Ctrl+Shift+U` | Send one prompt to several agents (Claude and Codex cells of every grid and window) |
| `Ctrl+Shift+D` | Add a prompt to the queue of the focused agent cell |
| `Ctrl+Alt+PageDown` / `Ctrl+Alt+PageUp` | Next / previous cell that waits for you (also from a detached window) |
| `Ctrl+Shift+F` | Find in the terminal of the focused cell |
| no key by default | Search in every terminal, copy the last answer or command output, scroll to the previous / next command: in the palette, and Settings gives each of them a key |
| `Ctrl+Wheel` | Zoom a single cell |
| Click on `src/a.ts:42` | Opens the file at that line in the editor, when it is in the folder of the cell or its project. In a program that takes the mouse (Claude Code on its full screen) hold `Ctrl` (`Cmd` on macOS); not in SSH cells |

Plain `Ctrl+T`, `Ctrl+B` and `Ctrl+W` in terminals are left alone on purpose: Claude Code and Codex use them.

## Files and editor

In the Files tree, `F2` renames, `Delete` moves to the trash, and `Ctrl+C` / `Ctrl+X` / `Ctrl+V` / `Ctrl+Z` / `Ctrl+A` copy, cut, paste, undo and select all.

A single click on a file, or `Space` on it in the tree, opens it in the preview tab (its name in italics) and leaves the keyboard in the tree: the next file opened that way replaces it instead of adding a tab. A double click on the file or on the tab, `Enter`, an edit, a save or dragging the tab keeps it open; a double click on the file and `Enter` also move the keyboard into the editor. In the Git panel, a double click on a change or on a file of a commit keeps its diff tab.

`Ctrl+N` opens a new untitled text file (not while the keyboard is in a terminal). In an editor tab, `Ctrl+S` saves the file, `Ctrl+Shift+S` saves it under another name and **Tab** inserts indentation. The editor toolbar offers line wrapping and a close button with unsaved-change protection (save, discard or cancel).
