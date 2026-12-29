---
name: security-pass
description: Goes through code or a change for security in fixed passes, from input and permissions to secrets and failures. Use when asked for a security check, before a release, or when code touches sign-in, payments, uploads, files or personal data.
---

# A security pass

First draw the lines: where does something come in from people or systems you do not control? Whatever crosses a line is suspect until it was checked. Then walk these passes in order.

## 1. Input

Follow each input to the place where it is used:

| It ends in | Look for | Right |
| --- | --- | --- |
| a query | text put together from pieces | parameters |
| a command | a shell | a list of arguments, no shell |
| a file path | `..`, absolute paths, links | resolve it, then compare with the allowed folder |
| a page | input written as markup | escaping, or a list of allowed tags |
| an address to fetch | inner addresses, redirects | a list of allowed hosts, checked again after each redirect |
| an object | formats that can start code | plain data, with its shape checked |

Also ask how large, how many and how deep it may be. The type of an upload is in its contents, not in its name.

## 2. Permission

- Who asks, may they do this, and may they do it to **this** record? Put the number of somebody else's record into the call. That missing check is the most common hole of all.
- The server decides. A hidden button is no protection.
- What does a forgotten case get? It has to be "no".
- Are the side doors the same: export, search, the old interface, background jobs?
- Can a foreign page start an action in the name of somebody who is signed in? Every call that changes something needs a proof that it came from here.

## 3. Signing in

Passwords are kept only as hashes made for passwords, slow and salted. Tokens are random, expire, never stand in an address and end with signing out and a new password. A wrong name and a wrong password get the same answer. Attempts are limited. Nobody invents their own encryption.

## 4. Secrets and personal data

- Search files, history, logs, messages, test data and the finished build. Report the place, never the value. What got out has to be replaced.
- What is logged, what goes to others, and which fields does nobody need?

## 5. What comes along

Dependencies with known holes that are really called, scripts at installation, downloads without a checksum, debug modes, default passwords, rights that are too wide, open ports.

## 6. Order and failure

- Can something change between the check and the use?
- What if the same action comes twice at the same moment, such as one voucher in two windows?
- When a check fails to run, does the door open or stay shut?

## Finding or noise

Finish the sentence: "Somebody who ... sends ... and gets ...". If you cannot, it is no finding. Look first for the code that would prevent it. Order by what is gained and how easily.

## Limits

Read, and try things only on a copy of your own. Never probe a running system without a yes from its owner. At the end name what you did not look at; a pass without findings is no proof of safety.
