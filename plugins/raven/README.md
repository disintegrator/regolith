# Raven

Open **+ → Raven** beside a conversation, or ask its agent to show you a review. You get
[Raven](https://github.com/disintegrator/raven)’s review of the checkout where that conversation works, including
uncommitted changes. Follow a name to its definition or references, mark declarations as read, and comment on lines.
Ask the agent to explain a change and it can write a line of inquiry into the review, with notes at the relevant lines.

For a wide diff, select the Raven tab and use Pi’s **Zoom the pane** command (`Ctrl+;` then `Z`, or `Cmd+;` then `Z`
on a Mac). Repeat to get the chat back.

The review follows Pi’s **Theme** and text size. Change either while writing a comment: the pane updates in place,
without losing what you typed. Pi supplies the colours, fonts, spacing and control sizes. Raven keeps its own colours
for code, diffs and notes. Older builds of `raven host` still work, but use Raven’s own appearance.

The diff is a snapshot. If the agent opens a newer one, choose **Load the new review** when you’re ready. You can
also use the reload button next to the folder after an edit or a disconnect. Save any comment you’re typing first:
Raven keeps the comments you’ve added, not text still in the editor.

**Send comments**, **Approve** and **Ask** show you the message first. Confirm in Pi to send it to that conversation
as yourself. The agent gets a new input even if it finished its turn hours ago. Cancelling leaves your drafts alone.

Replies appear in Raven under your comments and questions. You can resolve a comment or reopen it. The agent
resolves comments it addresses and explains what remains open.

## Set up

- Install [Raven v0.0.13 or later](https://github.com/disintegrator/raven/releases) on the machine where the conversation
  works. Check `raven host --help` there. `raven` and `git` must be on the machine’s `PATH`. This also applies to a
  checkout over SSH: nothing needs installing in your browser.
- Enable **Raven** in Pi’s Plugins. You need **Send** on the session and **Use** on the machine. The session’s agents
  need **Work** there. **Raven tools** in Settings controls which tools the agents get, independently of your pane.
- Language servers are optional. Raven uses the machine’s own `~/.config/raven/config.toml` and trust settings.
  Without a server you still get text lookups. Allow a repository’s own tools only if you trust it.
- Keep `raven mcp` configured in other harnesses. No MCP entry is needed in Pi. If you have one there, turn that
  entry off to avoid two sets of tools. The plugin never starts or stops the standalone background process.

Raven v0.0.13 ships its page as WebAssembly. If the page says WebAssembly is blocked, update the Regolith plugin
and reopen the pane. If a proxy adds a Content Security Policy, its `script-src` must also allow `'wasm-unsafe-eval'`
for the Raven frame. It doesn’t need JavaScript `'unsafe-eval'` or network access.

## What runs and what lasts

The first tool call or open pane starts `raven host` through Pi’s machine runner. The panes and tools of one session
share it for the same machine and folder. It speaks over pipes, not a web port or a shared socket. The page runs
in a sandbox in Pi; no review key or localhost link goes in the chat. Close the last pane and the program stops
a few seconds after its last call. Switching tabs leaves the pane open. The worker also stops using the program
when its agents leave that location or lose Work. The language servers run in the same process group, so the runner
can stop the whole group even after a worker crash. A custom launcher that detaches itself into another group
escapes that cleanup; configure the server command to run in the foreground.

Pi passes the pane’s appearance directly to the sandboxed page, not to the working machine. That includes the upright
Latin faces of Niphra Sans and Mono from Pi’s public font files. Other characters and missing fonts fall back to the
browser’s fonts. The review page itself can’t fetch files, and the standalone CLI’s theme is unchanged.

On HTTPS or localhost, Pi caches up to three versions of Raven’s interface in your browser, including the WebAssembly.
The first download uses Brotli if the browser supports it. Each time you open the pane, Pi checks your access and
verifies the cached copy against the SHA-256 hash of the running Raven’s page. A missing or outdated copy triggers a
fresh download. If browser storage is unavailable, you can still open the review.

The cache contains no sign-in links, diffs, source files or comments. Each link works once, within a minute, and only
while you have access. The review itself comes from the working machine each time.

Raven keeps the review on the working machine, in the same state files as the CLI. Version 0.0.13 starts a new
store in `$XDG_STATE_HOME/raven-blood` (usually `~/.local/state/raven-blood`). Reviews from earlier builds stay in
the old store. Pi keeps the conversation, not the running program. Opening the pane again can start a fresh engine.
Pi deduplicates retries of the same feedback.

## Agent tools

`regolith__raven__tools` in code mode:

- `open_review` shows the pane to people viewing the session. `describe_review` lists the change and declarations.
- `add_inquiry`, `remove_inquiry`, `order_inquiries` and `check_diagram` help explain the change.
- `focus_review` folds changes with a reason. `configure_review` chooses Focus, Diff or File.
- `reply_to_comments` replies to each sent comment and resolves those addressed. Requires a `raven host`
  with comment replies.
- `reply_to_followups` answers questions where you asked them. There is no `wait_for_review`: end the turn after asking.

These tools don’t accept an arbitrary folder, grant trust, approve a review or read unsent comments.

## Limits

- The target is the current checkout, not a PR URL. After switching branches, close the pane, let the program stop,
  then reopen it. Do the same to pick up comments written meanwhile in another host.
- Use the CLI for sharing a review as an HTML file. The sandbox doesn’t open external links or other windows.
- Separate Pi sessions and the standalone daemon have independent language-server pools and memory budgets.

## Test the integration

Regolith’s `npm test` uses a stand-in for Raven, including a language server that ignores requests to stop. To also
open the real review app and verify cleanup after a worker crash, run `RAVEN_BIN=/absolute/path/to/raven npm test`
from the Regolith checkout. The test uses a temporary Git repository and its own Raven settings.
