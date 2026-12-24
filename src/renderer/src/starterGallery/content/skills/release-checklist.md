---
name: release-checklist
description: A checklist for releasing a version, from the state of the code through version, notes and packages to the check after publishing. Use when preparing, checking or publishing a release.
---

# Release checklist

Go through the parts in order. For each point write down the result: **ok**, **problem** or **does not apply**, with one line of proof (a command, a file, a link). A point you did not check is not ok.

The instructions of the project come first. If they differ from this list, follow them and mention the difference.

## 1. The code

- [ ] The right branch, up to date with its remote, nothing uncommitted.
- [ ] All tests pass on exactly the commit that will be released. Look at the result of the build server, not only at your own machine.
- [ ] Type checks, linters and generated files are up to date.
- [ ] No open issue is marked as blocking this release.
- [ ] No debug switch, test address, unfinished feature or `TODO before release` is left in it.

## 2. What users have today

- [ ] Data and settings of the previous version still load. Try it with a real old file, not with an empty start.
- [ ] If somebody goes back to the previous version, it is clear what happens to their data.
- [ ] Removed or changed options, commands and interfaces are listed, each with what to do instead.
- [ ] Database changes were tried on a copy, and there is a way back or a backup.

## 3. Version and notes

- [ ] The version follows the rule of the project and is the same everywhere it is written. Search for the old number.
- [ ] The notes cover every change that users can notice since the last release. Compare with the history.
- [ ] What needs action stands at the top.
- [ ] Links, names and commands in the notes work.

## 4. The package

- [ ] Built from a clean state by the usual way, not by hand.
- [ ] The content is what it should be: nothing missing, no secrets, no local paths, no surprise in size.
- [ ] Installed on a clean machine, and as an update over the previous version. The main task works in both cases.
- [ ] Signatures and licence files are there if the project uses them.

## 5. Going out

Get a clear yes from the user before each of these, with the exact command shown:

- [ ] push,
- [ ] tag,
- [ ] publish or deploy,
- [ ] announce.

Know before you start how to stop or go back: which command, who may run it, how long it takes. Do not begin a release when nobody has time to watch it.

## 6. Afterwards

- [ ] The published version can be downloaded and starts.
- [ ] Automatic updates offer it.
- [ ] Errors and reports look normal for the first hours.
- [ ] Issues are closed or moved, and the next version is opened if the project does that.

## Report

Give the verdict first: **ready**, **ready with known risks** or **not ready**. Then only the points that are problems or could not be checked, each with what is needed to clear it. Do not paste the whole list when everything is ok.
