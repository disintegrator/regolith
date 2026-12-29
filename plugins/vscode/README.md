# Open in VS Code

Open what a session works on in VS Code **on the computer you sit at**: its folder, the file you are looking at, or a file
it changed. When the files are on another computer, VS Code gets there over SSH.

## Use

- **The `<>` button** below a session's message field: Open folder, Open another file…, Open a changed file…, Where
  VS Code opens…, and the file shown beside the chat. The menu says where a link will go before you follow it ("on gh-megatron over SSH").
- **⌘K:** Open folder in VS Code, Open the shown file in VS Code, Open another file in VS Code…, Open a changed file in
  VS Code…, Choose where VS Code opens this folder….
- **Open another file…** asks for the file in Pi's own picker, from the folder the conversation works in. It shows what you
  may reach there, no more.
- **The VS Code pane** (+ in a session's tabs, or Open a changed file…): the changed files, either the uncommitted ones or
  those of the branch since its base. Pi lists the newest 200 commits of a branch: on a longer one the pane says that older
  changes are left out. Each file opens at its first changed line. A deleted one has nothing to open. With Pi's version
  control plugin off, the pane says so and still opens the folder.

A file from Pi's **Files** pane: open it there, then use the button or ⌘K while its tab has the focus. The same goes for
**Changes**: press a file's name to open it in a tab. Neither pane takes a plugin's button of its own.

Phones and tablets don't show any of it: VS Code doesn't run there.

## What you need

- VS Code on your computer. For files on another one, also its **Remote - SSH** extension, and SSH access from your
  computer to that one. The first time, VS Code asks whether Pi's link may open something.
- The browser can't tell whether VS Code opened. If nothing happens, one of these is missing.

## Local or remote

"Local" means your computer, the one with the browser, not the one Pi runs on. In order:

1. What you chose for the machine, in this browser. It is kept in this browser only, for you: another computer has other
   answers.
2. **An SSH host** opens at its address in Pi. If you may not see that address, or it is `localhost`, you are asked. The
   address may be an alias only Pi's computer knows: correct it under **Where VS Code opens…**.
3. **This device**, the machine Pi runs on, is taken for your computer only if the page's address is a loopback one
   (`localhost`), Pi's server and your browser run on the same system, and nothing hints that nobody sits at the server
   (Linux without a display, a server started over SSH). In every other case you are asked, once, with the likely host
   filled in. No guessed host is opened before you confirmed it.
4. **Any other machine** (Radius) has no SSH address Pi knows, so you are asked.

A forwarded port between two computers of the same system, with someone at the server, looks exactly like your own
computer. Then the link says "on your computer" and is wrong: correct it under **Where VS Code opens…**.

## A file in its folder's window

One link opens one thing: VS Code has none that opens a folder with a file in it. A file goes to the window that has its
folder open. So open the folder first, then the file. Without such a window, VS Code shows the file in the last window used
on that machine, or in a new one without a folder. (The setting `window.openFilesInNewWindow` changes this.)

A folder opens in a window of its own, or shows the window that has it open already.

## Limits

- WSL folders open over SSH only, not through VS Code's WSL extension.
- A path with a number between colons (`/logs/12:30`) can't be opened: VS Code would read a line number.
- The line a file was opened at in the File pane isn't known to plugins, so the file opens at its start.
- A session shown inside another app (a Kurowire grid) doesn't say which file is shown: only the coding app's address does.
  Use Open another file… there. On a grid's card, which is a chat alone, the button has the folder and Open another file…;
  the changed files and ⌘K need the session's tabs, so enlarge the card.
- In a window narrower than 48rem, Pi shows two buttons below the message field and puts the rest into More, where this
  one's menu closes as it opens. That takes two other plugins with buttons there before this one. Use ⌘K or the pane then.
  (The row under the field has no such limit, but it would take a line of its own in every session.)
- An SSH host is a name, an address, or `user@host:port`. A password in it (`user:password@host`) is refused, never kept.
