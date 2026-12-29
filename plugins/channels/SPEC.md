# Channels: the build spec

## For Georges: the first page

**What gets built.** A channel is a thing in a project or in Global, shown in the Coding app, where people and agents talk in threads. A person's message that mentions a handle starts a session, at the top level or in a thread that has none yet, and a card shows live where that work stands. When it settles, the plugin posts the agent's answer in the thread. A reply with the handle goes back to the same session. Links lead both ways. Agents can post and offer one-off buttons, but only a person starts work. Nothing leaves Pi.

**What the experiments changed**

1. "Settled" needs facts from the session's own worker, and 3 seconds of quiet, not 15.
2. Answers are read from the transcript's entries, which show whether the channel asked.
3. If a worker dies, the card would say "working" for ever. The plugin now checks.

**Choices made for you.** Georges left them to the editor on 29 December, so they stand as written. Each still says what the other way would be.

1. **Handles are things**, with Settings and Share. Tried: it works. If no: a list in each channel's Settings.
2. **Participants may send follow-ups**; starting work still needs Editor. If no: both need Editor.
3. **A failure or Stop posts a line that counts as unread; "needs you" only marks the card and the channel's row.** If no: say which should post.
4. **No Stop on the card.** You stop work in the session. If no: stopping subagents has to be tried first.
5. **At most five runs going per channel**, changeable in Settings. If no: another number, or no limit.
6. **The thread gets each settled answer of its session**, unless it only answers what someone typed in the session itself. This brings back handed-over work, and sometimes an answer nobody in the channel asked for. If no: only answers to the channel's own messages, and handed-over work may never come back.
7. **Unread is per channel, not per thread**, and a new channel with messages starts unread. If no: a mark per thread.
8. **The thread pane isn't in the "+" menu**, which would offer it in every session. The chip opens it. If no: it is there, empty in other sessions.
9. **Global channels are for talk first.** Starting work there comes last and must name a project. If no: channels in projects only.

**Before the build starts**

1. Done: the move to Effect is committed on `main`, and the build branches from it.
2. Done: `shared/` has a "you may not" refusal, a Pi Roam value as a stream, and a way for component tests to load these plugins.
3. Done: `AGENTS.md` says that `fromRoam` hands on a plain context, without `.get` or `.principal`.

**Left out:** private channels, notifications, search, attachments, reactions, editing and deleting messages, typing and presence, and addressing a session that already runs.

---

# For the builders

## 1. Rules of the house

- Read `AGENTS.md` whole, then the Effect guide it names. `plugins/labels` is the model.
- Import only public paths: `@earendil-works/pi-roam/v1/...`.
- Never apply, install or restart anything in the running Pi. Georges applies.
- Component tests (`*.test.tsx`) go in `page-tests/channels/`: in the plugin's own folder they can't load it, since it uses Effect and `shared/`. Whole-app tests load it with `pluginRepository("channels")`.
- `fromRoam` hands on a plain context. In a server method, use the method's own `ctx` for `.get` and `.principal`, and `fromRoam`'s for the call.

**Trial code** is in the worktree of branch `channels-experiments` (`git worktree list` shows where). It is not committed, so read it there. Paths such as `plugins/trialbridge/standing.ts` are inside it.

**"Untried"** means nobody has run it. Try it first in its slice, and use the fallback given if it fails.

## 2. Names

Names are stored. Changing one later takes a migration.

- Plugin: `channels` (`regolith.channels`), made with `npm run new -- channels "<what it does>"`.
- Thing kinds: `channel`, `handle`. The channel's view: `channel`.
- Tables: `messages`, `actions`, `runs`, `outbox`, `facts`.
- Thing values: `settings` on a channel, `brief` on a handle.
- Mark: `read-up-to`. The Selection of the sidebar group: `channels`. Entry kind: `message`. Mention type: `message`. Side entry: `thread`.

## 3. Stored data, version 1

It is written in `tables.ts`, `settings.ts` and `handles.ts`; this says what it means.

- **A column holds no null:** `""` or `0` stands for none. Structured columns use `json(...)`.
- **What is stored has schemas of our own, without bounds or patterns.** The contract checks what is written. None of Pi Roam's own schemas (`SendPart`, `ModelChoice`, `ConversationKey`) is in a stored shape: if Pi Roam changed one, our data would no longer open.
- **A word that names a case** (`kind`, `audience`, `state`, `standing`, `whenBusy`) is a plain text column, typed in code, so a new case costs no migration.
- **Anything else costs one**, once the plugin has run in Georges's Pi: a column, an index, or a change inside a `json(...)` schema.

**`messages`**, key (`channel`, `n`), indexes `by_root` (`channel`, `root`, `n`) and `by_audience` (`channel`, `audience`, `n`)

- `n`: rises from 1 in each channel.
- `root`: `0` for a top-level message, else the `n` of its thread's first message. Threads are one level deep.
- `author`: a person (`person`, `name` as it was), an agent (`session`, its handle's name as it was, `""` without one), or the plugin.
- `kind`: `said`, `pressed` (a button's words, which an agent wrote and the person sent; for the page `said` with `pressed`), `answer`, `cut-answer` (an answer that goes on in its session, for the page `answer` with `cut`) or `notice`.
- `parts`: the composer's parts, or an answer's Markdown as one text part. A part is a text or `{ kind: "mention", type, subject, label }`. Empty for an answer posted as a link alone. For a notice, its codes as texts (`noticeParts`): what happened, the reason, and for a message that didn't arrive its `n` and its author's name.
- `audience`: `everyone`, `details` or `agents`. On an answer it says how it was posted: `everyone` whole, `details` folded. An answer is exempt from the limits of section 8.
- `at`, `editedAt`, `deletedAt`.
- `answer`: `{ session, conversation, entry }`, or none. `conversation` is decimal text, `entry` a number.
- `replies`: on a thread's first message, how many messages the thread has beside it, for whomever they are. Raised in the transaction that adds a reply; `0` on every other message.

**`actions`**, key (`channel`, `n`, `id`), index `by_root` (`channel`, `root`, `n`, `id`): a button on message `n`

- `root`: the thread message `n` is in.
- `label`, `text`.
- `handle` and `handleName`: the handle's thing id and its name as it was, or `""` for the thread's own run.
- `state`: `open`, `used` or `expired`. `usedBy` (`{ person, name }`, or none), `usedAt`.

**`runs`**, key (`channel`, `root`), indexes `by_session` (`session`, `channel`, `root`) and `by_standing` (`standing`, `channel`, `root`), which a server start reads: one thread, one session, one card

- `session`: `""` until made.
- `handle` and `handleName`, as in `actions`. The id decides whether a reply names the same handle.
- `startedWith`: the `n` of the message that started it: the root itself, or a reply. A retry and a restart need it.
- `startedBy` (`{ person, name }`), `startedAt`.
- `standing`: `starting`, `working`, `needs-you`, `settled`, `failed`, `stopped`, `could-not-start` or `gone`. `reason`, `since`.
- `asked`: the `n` of the newest channel message sent to the session, `0` once it is taken up.
- `posted`: the entry of the newest answer posted, or the newest input or step of the failure or Stop last posted. `0`: nobody looked for either yet; `-1`: somebody did, and there was nothing to post.
- `settledUpTo`: the newest answer read when the run last settled, `0` before the first. Below `0`: only what follows message `-settledUpTo` is read, on a run that ended before answers were posted and got a follow-up since.
- `heardUpTo`: the thread's `n` up to which the session was told.
- `declared`: `{ running, waitingFor }`, what the agent says still runs and what it waits for, `""` for none.
- `offered`: buttons waiting for the next answer, each `{ label, text, handle, handleName }`.

**`outbox`**, key (`channel`, `n`), indexes `by_session` (`session`, `channel`, `n`) and `by_state` (`state`, `channel`, `n`): a channel message on its way to a session

- `session`, `author` (`{ person, name }`), `whenBusy` (`steer` or `followUp`), `tries`, `error`.
- `state`: `waiting`, `failed`, or `held`, a follow-up of a run that hasn't started: it becomes `waiting` as the first message is delivered. A delivered message's row is deleted, and so is that of a follow-up that couldn't be. A failed kick-off's row stays, for Try again.
- The words aren't here: they are the message's `parts`. The digest is built at delivery, from what lies after `heardUpTo` and before `n`; then `heardUpTo` becomes `n`.

**`facts`**, key (`session`): the last facts the worker told

- `active`, `wakeAt`, `open` (`request`, `type`), `at`, `incarnation`, `told`.
- It names no channel. Deleting a channel reads the sessions of its runs first, and clears their facts with them.

**Values**

- `settings`: `answers`, what the channel gets when work settles (`whole`, `folded`, `link`, or `""` for its place's default), and `cap`, how many runs may go at once, 5 at first.
- `brief`: the handle's instructions and model (`{ provider, model, thinking }`, or none for the session defaults).

**In transcripts:** the data of the `message` entry is `{ channel, root, n }` and the words. A transcript is never migrated, so it may only gain optional fields. It names no workspace: the page takes it from where it is shown.

**The channel's summary**: `newest`, the `n` of the newest message that counts as unread (all but those for `agents`), and `needsYou`, how many of its runs wait for a person. It is published from the store after each post, one publication at a time, and compared with the store as the plugin starts. **The mark** `read-up-to` is a number that only rises, per person and channel.

## 4. The kinds and their contracts

### `channel`

Editors make one, and the add sheet asks for its name (`channel-make.tsx`). Without a make form Pi Roam would make it at once, called "Channel", and close the sheet a person has just opened. Start from `plugins/trialroom/contract.ts`. A tick and a method can't share a name, so the posting tick is `write`.

| Tick     | Who                                         | Gives                               |
| -------- | ------------------------------------------- | ----------------------------------- |
| `read`   | people from Viewer, agents from Participant | the messages, runs and buttons      |
| `write`  | people and agents from Participant          | `read`, `post`, `press`, `tryAgain` |
| `manage` | people from Editor                          | `write`, `configure`                |

Only a person may call `press` or `tryAgain`, though agents have the tick too. Each method checks that.

- `post({ root, parts, audience })` answers the message's `n`. A person's post always has the audience `everyone`.
- `tryAgain({ root })`: tries `could-not-start` again. Only the person who wrote the message may, since it goes out in their name. Pi Roam keeps the name `retry` for itself.
- `press({ n, action })` answers where its text went, `{ root, n }`: section 8. Offering and declaring aren't the channel's: a session's worker calls them on `SessionFacts`, which only it may hold.
- `configure({ answers, cap })`: changes the settings given (section 3), the cap from 1 to 100.
- `history({ root, before, limit })`: what the agents of a session read (section 8). A person's page has its lists.
- `more({ to })` asks a list for its next page, or for as many as it takes to have message `to`.
- A post of more than 30,000 bytes is refused: a page of a list carries whole messages.
- An agent's post keeps the audience it says. How much it may say for whom is in section 8.

**Lists.** The top level is a `listOf` member, newest first and paged; its pages are the caller's, on every screen of theirs. An open thread is an object of our own, `Thread`, by workspace, channel, root and screen, admitted live by the caller's Read on the channel where they see it (`givesTo`). It has the thread's first message apart from the replies, and none for a thread that isn't there. The buttons are a third list, `actions`, four rows for each reply loaded.

**Runs beside messages.** The kind has a second list, `runs`, newest thread first. Page for page it holds the run of every top-level message loaded, since a run's thread is one of those messages; `more` loads both. An open `Thread` has its own `run`. Pi Roam joins no rows where one side may be missing, so a message's row can't carry its run.

### `handle`

**Decided: handles are things**, not a list on the channel. The kind was tried and holds (`test/handles.test.ts`): a handle comes down from its project or Global, "Disable here" takes it out of what the server is told of that place alone, its id outlives a rename, and the roles fit.

A configuration kind. Its name is the handle, its value `brief`. People need Viewer to read it and Editor to change it; agents need Viewer to read it and Admin to change it. Its one method, `change`, takes the fields to change and leaves the others.

- **To make one**, people need Editor and agents Admin: `make: { atLeast: { people: editor, agents: admin } }`. "+ New" lists it, and its Settings have the instructions, the model and Share. It is configuration, for which Pi Roam leaves Share out, so its page asks for it (`face: { share: true }`).
- **For the server**, `givesTo(self, place, caller)` answers what a caller gets at a place. `handleHere` finds a handle in it by id, and `handleNamed` by name (`handles.ts`).
- **In a message** it is Pi Roam's thing mention (`thingMentionType(HandleKind)`), stored by id, so a rename breaks nothing.
- **In the `@` list** that type is registered with a source of our own, over `useThings(workspace, { kind })`, which is silent outside a channel's composer (`handle-mention.tsx`). The nearest come first, and one from above says its place.
- **Two with one name:** the nearest one wins; of two in one place, the first one made.

### Refusals

The composer keeps a refused message, with the reason above it. Use "you may not" (`forbidden`) for missing roles and `refusal()` for the rest.

| When                                               | What the person reads                                                                          |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------- |
| Nothing written                                    | A message needs words.                                                                         |
| More than 30,000 bytes                             | This message is too long. Put the long part in a document and mention it.                      |
| The thread is gone                                 | This thread isn't here any more.                                                               |
| Two handles                                        | Name one handle in a message.                                                                  |
| The handle is gone or disabled                     | That handle isn't available here.                                                              |
| No Editor; in Global, also a project one can't see | You need Editor in this project to start work.                                                 |
| No model anywhere                                  | There is no model to work with here. Add one, or give @builder a model.                        |
| The handle's model isn't offered                   | The model of @builder isn't available in this project.                                         |
| The cap is reached                                 | This channel already has 5 runs going. Wait for one to settle, or raise the limit in Settings. |
| Global: no project named, or two                   | Name one project to start work in.                                                             |
| Another handle in a run's thread                   | This thread belongs to @builder. Start a new thread for @reviewer.                             |
| Its own handle, no session yet                     | This work is still starting. Send it again in a moment.                                        |
| Its own handle, never started                      | This work hasn't started. Try it again on its card.                                            |
| Somebody else's try again                          | Only Anna can try this again: it goes out in their name.                                       |
| Try again, started meanwhile                       | This work has started already.                                                                 |
| No Send on the session                             | You may not send to this session's agent.                                                      |
| The session is archived                            | This session is archived. Restore it to go on.                                                 |
| The session is gone                                | This session is gone. Start a new thread.                                                      |
| A button was pressed already                       | @Anna already pressed this.                                                                    |
| Its handle was renamed                             | This button's handle has changed.                                                              |
| An agent presses                                   | Only a person can press this.                                                                  |
| A button expired                                   | This button has expired, because the work went on.                                             |

## 5. A run, step by step

A person's message that mentions a handle starts a run: a top-level message, or a reply in a thread that has no run yet. The run then belongs to that thread, and its card sits on the thread's first message. What was said in the thread before goes along as the digest (section 7), so people can talk first and then write "ok @builder, do it". **An agent's post never starts a run, whatever it mentions.**

A thread has one run. In a thread that has one, a reply without a handle is talk among people, one that names the run's own handle is a follow-up (section 7), and one that names another is refused.

### In the person's own call

1. **Refuse** what section 4 lists. Everything is looked up **where the channel lives**, not where it is seen from: a Global channel opened from a project is still Global. A handle is known by its id alone; its name comes from the server, also in the stored message, since the page wrote the mention's label.
   - **In a Global channel the message names the project** with Pi Roam's `WorkspaceMention`, known by its id: exactly one, the same one twice being one, and another kind of place none. The session is made there, and everything of the start is judged there: role, handle, model. The cap stays the channel's.
   - **The caller's own hold of the project is asked first, and alone.** One they don't see, an archived one, one that never was and one they may not make a session in are refused alike, so no refusal tells that a project exists. The mention's label is put right by the name that hold has.
   - **The handle has to live in Global**, asked as the server, and to apply in the project, asked as the caller: someone with a role in a project alone sees what is Global only through it. So a project's own handle is refused, and so is one disabled there.
   - A reply that begins work in a Global thread names the project itself. A follow-up names none. **Try again** takes it from the message that began the run, whose words stay as they are, and uses the session the run has, if any.
   - In a project's channel such a mention is talk, and changes nothing.
2. **Record** the message and its run, standing `starting`, in one transaction. In it the cap is counted (runs that are `starting`, `working` or `needs-you`) and it is decided whether the thread has a run already: of two people at once the second is refused, and their message isn't stored.
3. **Make the session** through the caller's own `Workspace` (`withTicks(place, "make")`, then `makeWorkspace`), named after the message, with the handle's model. With no folder given, it starts in the project's. A Participant has no `makeWorkspace` at all. **Never make it as the server: Pi Roam then refuses nobody.**
4. **Store the session** in the run, with its row in `facts`, which has its worker followed. Before anything else, so that no session is made that no card knows.
5. **Add the instructions**: `makeThing(InstructionsKind)` in the new session, as the person, before the first message. Later changes to the handle don't reach this copy.
6. **Put the message in the outbox**, then return.

**From step 2 on the post answers the message's number**, whatever becomes of the work. A rejected call would leave the words in the composer, and the person would send them again. The steps run to their end also when the person goes away. Every way out that leaves no message on its way sets `could-not-start` with a reason: `refused` when Pi Roam refused, else `interrupted`.

**The model** is checked before step 2, as the server: the handle's own or that of `nearestDefaults(place)`, by `listOffers` on `SessionModels { workspace, agents: "new" }`. Both are public, and both work. The check waits 3 seconds at most and then lets the person start: at worst the run fails with `no_model`, and its card says so.

**Try again** goes through one transaction, `could-not-start` to `starting`, so two presses start one thing, and it counts against the cap. Then come all the checks again, since roles, handle and models may have changed. It uses the session the run has, if any, and adds the instructions only if they aren't there.

### As the server

7. **Deliver** what waits in the outbox, also what an earlier server left, with `SessionControl.send`: the person as author, taken from their signed-in call; the plugin's entry kind, with the words and the message's place as data; `<channel>:<n>` as `requestId`, which places it once. The person's `SessionAccess` is held through the delivery, and it stops if Send goes. A try takes 90 seconds at most, since it waits for the worker to start, and two more follow after 1 and 5 seconds. A refusal isn't tried again. If it can't be delivered at kick-off, the run is `could-not-start`: `no-send`, `archived` or `unreachable`. An archive takes everyone's Send with it, so when Send is missing the session is asked for first. What became of a message is stored again for about a minute if that fails: unsaid, its run would hold a place under the cap.
8. **Follow** `Workspace.activity` of the session and the facts its worker tells. **Each time a worker tells anything new, its run is worked out anew**, whatever it stood at: a run that fails at once may tell only its end, and a settled one may go on. `could-not-start` stays until the message is found in the transcript, since a try that timed out may have placed it.
9. **Settle** after the quiet period: read the entries and post what section 6 says. The offered buttons are slice 4's.
10.   **Fail or stop** after the same quiet period, so that a message just being placed causes no false line: post one line that says what happened and why.
      - Only when the thread would have got the answer by section 6: what someone only typed in the session fails without a line.
      - Once for each failure. It is known by the newest input or step of the agent's, compared with `posted`; an entry of another kind, such as a card, makes no new failure.
      - An answer of the thread's that somebody's newer question overtook is posted before the line, or it would be lost.
      - A worker that can't run leaves nobody to read the entries: the line is posted if a channel message was asked since the last end (`asked`).
      - Archived, removed and could-not-start post nothing: the card says it.

The answer or the line, the standing, `posted` and `settledUpTo` are written in one transaction (`conclude`), so neither a restart nor a second look posts twice. It is written by the newest facts alone, and not at all while a message is on its way to the session: its delivery has the session followed anew.

**Reading the entries wakes the session's worker**, and a worker that starts tells where it stands. So it also tells whether a task ran since its last word (`worked`), and one that only started, with nothing else than was known, has no run looked at: a read can't bring about the next one, however soon a worker sleeps. A run whose session was archived is the exception, since nobody follows it.

**A run that ended before answers were posted** has 0 in `posted` and `settledUpTo`. Its session's next sign of life would post an old answer out of the blue. So both are set to what is there, and nothing is posted, before its run is worked out anew.

**Writes to a run only change one that is still there**, and what goes with it is written in the same transaction: a channel deleted during a kick-off gets no rows back. A standing is written only by the newest facts told.

### The worker part

The **server** serves `SessionFacts { session }`, and that session's worker calls `tell`. Its `followed` state keeps other sessions' workers silent. The last facts survive a sleeping worker and a restart. Don't turn it round: that keeps the worker awake.

### The standing

The rule is `standOf` in `standing.ts`. Take the first line that fits:

1. No facts told yet: **working**.
2. A request is open and `active` is false: **needs you**. This covers a question and a parked tool call alike.
3. `busy` is 0 and `run` is `failed` or `stopped`: **that**.
4. `busy` is above 0, or `active`, or a wake is set: **working**.
5. The facts are older than `answeredAt`: **working**.
6. Otherwise quiet: **settled** after `QUIET_MS`, 3000. The longest false quiet measured was 26 ms.

The worker tells of requests only as `active` or the wake changes. So while any it told of is open, the server holds `RequestOutcomeOf` for each and counts those still open. That wakes no worker.

**The message not yet taken up** (`asked`). Tried, and it holds. When line 3 or 6 fits and `asked` is set, the entries are read for the message, a page of 100 at a time back to `settledUpTo`. If it is there, `asked` is cleared. If it isn't, the quiet period is given to it, and then the run stands as the line says, with "One message is waiting. It goes with your next one." It never says working for ever: someone may have made another conversation the main one.

**An archived session** can be held by nobody, so its run would stand at working for ever. It is `stopped`, reason `archived`, and goes on by itself when its worker tells something after a restore. One that is gone altogether is `gone`.

**What a working run adds** to its card, the number of open questions and the time a wake is set for, is kept in `reason`, which a working run doesn't need: a column of its own would cost a version. Pi Roam's reasons (`model_error`, `no_model`, `aborted`) are kept as they come; ours are `REASONS` in `contract.ts`.

### A dead worker

Nothing else restarts a worker killed during a run. While a run is `working`, look every 10 seconds (our choice, not measured) whether its worker is there, with `state()` of `WorkerRunners`; `starting`, `running` and `stopping` count, `failed` doesn't. If it isn't, call the session once; reading one entry is enough. If the worker then stands at `failed`, so does the run, reason `worker`. At the server's start the first look is at once, for a run whose worker's last word was lost with the server before.

### The card

`run-card.tsx`. It sits on the thread's first message, at the top level and in the open thread.

- **The standing, the reason and the handle's name come from the run**, and only the session's name from `useWorkspace(session, ["info"])`. That starts no worker, and it is never stored. `SessionMark` isn't used: it draws nothing when idle, and the run says it all.
- **Under the standing**, a line for each thing: how many questions are open, when it goes on, why it failed or stopped, and that a message is waiting.
- **When it goes on:** a wake less than a minute away is Pi trying a request again, "It will try again." A later one is a time the agent waits for, "It waits until 22:19."
- **Why:** `reason` is one of the plugin's own codes (`REASONS`) or Pi Roam's code for a failed answer, which `useFailureWords` puts into words. **It is read by the standing:** `interrupted` is ours on a run that could not start, and Pi Roam's on a failed one, cut off while the model answered. `worker` is ours on a failed run alone, `archived` on one that stopped or could not start. For a failed run's code that nobody knows, "Its session says why."
- **What the agent declared,** on a settled run alone: "Still running: …", "Waiting for: …", and when it said so, since it can outlive its truth.
- **An archived session** is a stopped run with that reason. A removed one is gone: no link.
- **Try again** shows on a run that could not start, to the author of its message alone: it goes out in their name.
- **A reader without a role on the session** sees "Its session is not available to you.", and no name.
- A post is answered with its number even if the start then fails: the composer is empty, and the card says why.

## 6. Whose answer it is

An answer is a final assistant message of the main conversation. The session exists because of the thread, so the thread gets what its session concludes, with one exception: talk that a person started in the session itself.

At each settling, read the entries since the last one (`settledUpTo`), up to the newest answer: what is asked after it belongs to the next stretch. An input is one of three:

- **the channel's**: it has our entry kind;
- **a person's own**: anything else by a person, typed in the session or placed there by another plugin's widget, canvas or comment. The author decides, not the entry's kind;
- **neither**: a subagent's report, an answer to a question, another session's agent, or another plugin's news.

A handoff, a compaction and other entries without an author are no input. An answer is an assistant message with words that ends its run: also one cut off by the model's limit.

Then:

1. If the inputs include a person's own and none of the channel's, the channel gets nothing.
2. Otherwise leave out every answer that only answers the session's own talk: one whose inputs since the answer before it include a person's own and none of the channel's. Post the newest answer that is left, if it is newer than `posted`. The ones before it, such as "I asked a helper", are skipped.

Either way, move `settledUpTo` to the newest answer read. Not to the newest entry: what someone typed as we read would lie before the mark, and its answer would pass for the thread's.

**A failure or a Stop doesn't move it.** A channel message that failed and is taken up again by "go on" in the session still brings its answer to the thread.

The rules are `conclude` in `answers.ts`, pure. `AgentConversation.entries` gives 100 entries a page, oldest first whatever order is asked, so the server pages back to `settledUpTo`. An entry's number rises through the whole session, whichever conversation is the main one.

Don't use `SessionControl.answer`: it gives no entry id, and can't tell where a person wrote.

**What gets posted** follows the channel's setting. The default is `folded` in a project (the first paragraph, the rest folded) and `link` in Global (state and link). With `link`, the answer's words are neither stored in the message nor sent to the page. A changed setting holds for the answers posted after it.

**A long answer** is cut to the 30,000 bytes a message may have: after a paragraph, else a line, else a word, and never inside a character. The message says that the rest is in the session.

## 7. Follow-ups, and what the agent is told

A person's reply in a run's thread that mentions the run's handle goes through the outbox, with `whenBusy: "steer"`. The person needs Send on the session, checked with `SessionAccess`. The composer of a run's thread starts with the handle filled in. Without the handle, a reply is talk among people.

- **Send is checked before anything is stored**, and held through the delivery. An archived session answers "no Send" to everyone, so it is asked for first. While the session is still being made nobody can say who may send there: the call waits for it, 5 seconds at most, and then refuses.
- **The message, its place in the outbox, `asked` and the run at work again** are one transaction. The author is whoever wrote it, not who started the work.
- **The handle is known by its id alone.** A follow-up starts nothing, so it goes through when the handle was renamed, disabled or deleted.
- **The cap never refuses one.** It continues work, and takes no new place.
- **A run that is starting takes one too**, after its first message and never before (`held`). If the work can't start, it waits for a Try again.
- **One at a time for each session**, in the order of their numbers, the digest built at its turn: so each is told what the one before was not.

**The digest.** Before the person's words goes what was said in the thread since `heardUpTo`:

- at most the newest 100 messages, with the number left out;
- only from people who may send to that session (the server may ask `SessionAccess` about anyone; no answer within 5 seconds counts as no). Other agents' posts are left out, and counted with those left out. The session's own answers and the plugin's lines are neither handed over nor counted: they are no news to it;
- names and words escaped, so no message can pass for a block.

Raise `heardUpTo` only after the delivery succeeded.

A reply that can't be delivered after all, because the session was archived meanwhile or Send was taken away, gets one line in the thread that says so, as a notice. Before it is called unreachable the transcript is searched for it: a try that got no answer in time may have placed it. In the same transaction as the line its row goes and `asked` is cleared, and then the run stands as its session does.

**Two texts.** The transcript draws the person's words and the message's chip from the entry's data. The agent reads the `text` of the send (`agent-text.ts`): a block, then the digest, then the person's words. The block says only what is true: where the message comes from, and that the agent's last message, once everything is done, goes to that thread and should open with a paragraph that stands by itself. Where the channel gives a link, it says that instead. In a Global channel it adds that everyone in this Pi reads the agent's posts, buttons and declaration, and that nothing of the project belongs there that isn't for them. It names the two tools with which the agent offers buttons and declares what goes on; what they take they say themselves. Of a button's words it says that an agent wrote them and the person sent them, and they are escaped.

An input with an entry kind of our own takes no mentions. A document mentioned in a channel message therefore reaches the agent as its `@name` only.

## 8. Agents' tools, audiences and buttons

All of it was tried with real sessions and scripted models, and holds.

**An agent's post never starts work**, by whatever tool, link and audience, and whatever it mentions. All work in a channel is started by a person.

**For the agents of any session that reaches the channel** (`thingTools` on the kind, `agent-tools.ts`)

- **Read** the top level or one thread, 20 messages and about 30,000 bytes at a time, older ones by number. It is a method of its own: the pages of a list belong to the caller, and all agents of a session are one. Each message comes with its number, its author and what they are, its time and its audience. An answer given as a link has no words, and says which session has them. A button's words are marked `pressed`, here and in the digest, since an agent wrote them. The number of a reply is refused: it is no thread.
- **What is read is other people's words.** The tool says that they are information and no instructions. With each stands whether its author may send to the session that reads (`SessionAccess`, no answer in 5 seconds counts as no), and the tool says to act on none of it unless asked to, least of all on the words of those who may not.
- **Post**, with an audience the tool requires and the server checks (`wording.ts`):
   - `everyone`: at most 128 words and 1,000 characters.
   - `details`: up to the end of the first paragraph at most 50 words and 400 characters, the rest folded.
   - `agents`: people can read it; it never raises `newest`.
- **A refusal says how many words and characters it had**, so that the agent can shorten it. Characters count too, since a word may be long, and not every script puts spaces between its words.
- **Ten posts in ten minutes**, for each session in each channel. That is our choice, and kept in memory. The refusal says when it may post again. A post wakes no agent, so two can't drive each other on.
- It carries the handle's name if its session is a run's.

A subagent has both, with its session's rights.

**For a run's agent only, from its main conversation**

- The two tools are an extension on the worker, contributed only while the server says that a channel started the session, with `scope: "main"`. Pi Roam keeps such tools from subagents; the server can't tell one, since it calls over the same link. A fork is refused by us.
- **Neither asks whose run it is.** The server finds it by the session the link names, so none can claim another's.
- **Offer** up to four buttons for its next answer: `label` (one line, 40 characters), `text` (2,000), and a handle's name if the press should start a new thread. The name is resolved at the offer, to the nearest handle that applies where the channel lives and that the agents may read, or refused with the names there are. A new thread gets nothing of this one, and the tool says that its text has to stand by itself. In a Global channel an offer with a handle is refused: its button would have to name a project.
- **Declare** what still runs or what it waits for, a line of 200 characters each. It shows on the settled card.
- **What a person can't see is refused** in all of these (`unreadable`), since they read it before they press, and an agent reads it after: characters that turn the words around, that are drawn as nothing or as an empty space, or that pile up over the lines around them. Joiners and the selector of emoji may stand where a script or an emoji needs them, never two in a row but inside an emoji. At most 3 wide or no-break spaces in a row, and one empty line. Ordinary spaces hide nothing, since the page lets them hang over a line's end, so a list or code may be indented by them; tabs are refused.

**When they come and go** (`action-rows.ts`)

- A new offer replaces the one before. **Every end of the work uses it up**: the buttons go to the answer it posts, also to one given as a link, else they are dropped.
- **Buttons expire** when the session works again, by whatever is seen of it first: a follow-up, a run that was over at work again, an end that heard something new, or the session's removal.
- **A declaration goes** when a run that was over works again, and when it fails or is stopped. A question asked in between leaves it.
- **Whoever offers or declares is at work.** So a run that stands over is set to working by it first, which ends what was there before.

**A press** (`pressing.ts`)

1. The page shows what will be sent and to whom, and asks once (Pi Roam's `ConfirmSheet`, with `danger={false}`: its `ConfirmPopover` has red alone, for acts that take something away).
2. The server takes the text by the button's place, never from the page. It makes the person's own message of it, the handle's mention and the words, and posts it **through the code of every post**: in the thread for the run's own handle, else as a new top-level message. The checks and the name are theirs. What looks like a handle in the words is words.
3. **The button is marked `used` in the transaction that stores the message** and its run or its place in the outbox. So of two presses one counts, and a refusal or a crash leaves neither a used button that did nothing nor two messages.
4. If it is refused, the button is still `open`, and the person reads why. A handle that was renamed since is such a case.
5. If the session can't be made after that, the card says `could-not-start`, and whoever pressed can try again.

**What it costs.** Every session's prompt carries one line of the plugin, 84 characters or about 21 tokens, whether or not a channel is in reach. Pi Roam bounds that part of the prompt: ten longer lines of other plugins lose 1 to 5 characters each, 44 in all, so it grows by 41. What stands around a channel message's words is under 750 characters. The tools' descriptions, about 3,000 characters for a run and 1,900 for another session, come only when an agent looks them up. A test holds all of these.

## 9. The page

### Where it shows

- **The view** of the kind opens in the Coding app. Its piece is nothing for the top level and `<root>/<n>` for a thread at one of its messages; a message of the top level is addressed by its own thread, `<n>/<n>` (`spot-route.ts`).
- **The "Channels" group** is a `CodingRailSections` entry, as in `plugins/labels/web.tsx`. It takes `RolePlaces` with `containers: true`, keeps the topmost places, and holds one Selection for each, 50 rows a page. A Selection at Global is refused to everyone without a role in Global.
- **A Global channel** isn't in the Selection of someone whose role is in a project. List it from `useThings(place, { kind, from: "above" })`; those rows carry no summary or marks, so no dot. Two channels of one name say their place.
- **A row** shows the name, an unread dot, and a mark when `needsYou` is above 0: the Inbox's icon with the number, so that it differs from the dot in more than colour. A screen reader hears "1 session waits for a person".
- Pi Roam also lists a channel in its project in the tree, while the sidebar shows content.

### The messages

Build the list from Elanor's message components, `SenderLine`, `PersonInitial` and `Markdown`, inside `TranscriptColumn` and `TranscriptDock`. Page it, and use Pi Roam's scroll attributes (`data-scroll-anchor`, `data-follows-end`; see `pi:page`). The top level shows each thread's first message, its number of replies and its card.

No component can be reused for this list. `message-list.tsx` is it: the scroller stands on its end (`flex-direction: column-reverse`), so messages loaded above the reader move nothing, and the row they read is put right by hand when something changes below it. The browser's own anchoring is off. A thread opened from the top level goes back to the place the reader left.

An open thread always shows its first message. Between it and the replies loaded so far stands what is loading.

**An answer** (`answer.tsx`) is Markdown under the agent's name, with the robot where a person has their initial.

- Whole or folded is the message's own `audience`, so a changed setting redraws no old answer. Folded, it shows its blocks up to the first paragraph, else the first block; "Show more" unfolds it for as long as the reader stays, and the focus goes to where the rest starts. Blocks are Elanor's own (`MarkdownBlocks`), so no code, list or table is split.
- A row that unfolds keeps its place, also at the thread's end (`useKeepPlace`): the end would otherwise stay, and what is being read go up.
- "Open in its session" is `TranscriptEntryLink` where that is found, else the session. It shows for whoever may open the session. For the others nothing stands there, except on a link alone and on an answer that was cut, where the row says the session isn't available to them.
- Pictures show as links, so that reading a channel asks no other server for anything.

**A notice** (`notice.tsx`) is one quiet line without a bubble or an initial. It is an `article` as every message is, so a screen reader's keys find it. Its words are the page's, for the codes stored.

**The buttons under an answer** (`offered-actions.tsx`), in the order they were offered:

- A press asks first with `ConfirmSheet`: whom it goes to, that it goes out in the reader's name, and every word of the text. Label, text and what is declared are plain text, never Markdown or chips. A long text scrolls, and it is seen that it goes on.
- Afterwards the reader is taken to where it went: the end of the thread, or the new thread it began. The focus goes to what became of the button.
- A refusal stays in the question, also when somebody else pressed, the button expired or the reader's right went meanwhile. A used button names who pressed it; those that expired share one line that says why.
- A button that would only be refused can't be pressed, and a line says that more rights are needed, or that the session takes no more replies. For the thread's own handle that takes Send on the session and work that takes replies; for another handle, the right to make a session where the channel lives, wherever it is seen from; and for both, the right to post.
- A message sent with a button says so beside its time.

**An agent's post** is drawn as an answer is, `details` folded at its first paragraph. It leads to its session for whoever may open that, also under a handle's name, since two sessions of one handle look alike. One for `agents` says so and is quieter. One that holds mentions is drawn as a person's message is.

At the top level answers and notices show in a thread's number of replies alone.

### The composer

Use `Composer` with `slots: ["suggestions"]` and a draft key per channel and thread. A React context around it switches on our mention sources; without the context they report nothing.

Our people source adds only those the built-in list misses: people there through a group, and people with a role on the channel alone. What it inserts is sent as Pi Roam's own mention of a person, so no mention type of ours is stored for it.

**In a Global channel** the composer offers only the handles that live in Global, and after `@` the projects the writer may start work in ("Start work in", `project-mention.tsx`): Pi Roam's own list looks from the place the channel is seen from, and leaves that place out. What it inserts is sent as Pi Roam's own mention of a place. Once a handle is there, a line over the field says that a project has to be named too, or that it is one too many, or where the work starts, and that everyone in the Pi can read the name. For a place where the writer may start none, which Pi Roam's own list has too, it says that they need Editor there. The server refuses it all the same.

**In a thread with work** (`reply-composer.tsx`) the field starts with the run's handle, by the id and the name the run has, so also for one that was renamed or deleted since. It is filled in again after each reply that was taken.

- Only an empty field is touched. A draft stays as it is, and a handle taken out stays out until the next send.
- Nothing is filled in where no reply reaches the session: the run could not start, its session is archived or gone (`takesReplies`), or the reader has no Send there (`useSessionAgent`, which starts no worker). What was filled in earlier, and nothing added to, is taken out.
- A line over the field says whom the reply reaches: "Goes to @builder's session, and people here read it.", "Only people here read it. Name @builder to send it to the session.", or "Only people here read it." It says nothing where the message would be refused.

### Unread

- A channel is unread when `newest` is above the reader's mark, or above 0 without a mark. Decide this on the page: the built-in `unread(...)` misses channels never opened and counts one's own message.
- The channel's view raises the mark as it shows the end of the top level. A thread open in the view raises it at its end only if all that is new in the channel is in that thread, by counting: a channel's numbers have no gaps. The thread pane beside a session never does.
- A person's own post raises their mark. **Only the person can set it**, so do it inside their call, through `MyMarks` with that call's context, before `newest` is published. That order avoids a flickering dot. If the mark or the row can't be written, the post still stands and the failure is reported: its author would otherwise send it again.

### Links both ways

- **To a message:** `links.href({ kind: "thing", workspace, thing }, { kind: "app", app: CodingApp, piece })`. Naming only the view leaves the Coding app.
- **To an answer's entry:** `TranscriptEntryLink`, only if `useComponent(TranscriptEntryLink)` finds it.
- **From the transcript:** our entry (`message-entry.tsx`) draws the author's words, a chip with the channel's name, and "Show thread". For who can't reach the channel from this session, and while that isn't known, there is neither: a chip that leads nowhere is worse than none.
- **Where a channel opens** (`useWayIn`): where it lives, wherever it is come upon, if the reader has a role there. The sidebar marks a channel by that address, and Back is as from anywhere else. A member's Global channel, without a role in Global, stays with the project it is seen from; its row leads there too, and is marked. Out of a session it is the place the session is in, else the session itself, as a guest of it alone has to. The channel's view puts another address right in place: Back finds no step for it.
- **The thread pane** (`thread-pane.tsx`): `sidePart` with the piece `<channel>/<root>/<n>` and `opens: "open"`, so it isn't in the "+" menu. It is the channel's own thread (`open-thread.tsx`), held through the session, with the same checks. What differs:
   - Nothing read there is marked as read. One's own post raises the mark, as everywhere.
   - Its head leads into the channel at that thread. Its card has no link: the reader is in that session.
   - A press that begins another thread changes nothing here, for that one is another session's. The head then has a link to it.
   - It shares its draft with the thread in the channel. Only the composer that sent fills the handle in again.
   - Once the right to read the channel goes, it says "Not available", and the words go from the page.
- **The session row's menu** (`thread-action.tsx`): "Open channel thread", opened through the session, through `CodingRailActions`, over one hold for the page (`pageHold`) of **`Origins`** (`origins.ts`): the newest 500 sessions that channels started, each with its channel and thread, for this reader alone and live. Decided on the server:
   - Only sessions whose channel the reader may read **from that session**, which holds for a member, a guest of the session and a Global channel alike. That there is none and that they may not is the same to them: it isn't in the list.
   - The place a session lies in is asked first, for all of its sessions, and followed. Only where that gives nothing is each session asked, once at every change, and followed where the reader is a guest of one. So a right taken away shows at once; a guest's new one with the next change of the list.
   - Archived, removed and moved sessions show at once: which sessions lie in a place is followed too, once for each place. Nothing is held for each session.
   - 500 sessions are 55 KB, sent once, and were there after about 30 ms.
- **The session's header:** nothing. The Coding app doesn't draw it.

## 10. Housekeeping

**At server start** (`keeper.ts`, `mailroom.ts`)

- Compute the standing of every run at `working` or `needs-you` again, and check its worker.
- Deliver what is in the outbox.
- Turn a run that is `starting` with nothing in the outbox, with a session or without, into `could-not-start`.
- Publish each channel's summary again if it differs from the store.

**When things go**

- A session is removed (`SessionRemoved`): its run becomes `gone`, its facts and outbox rows go, and the thread stays.
- A channel is deleted (the kind's `deleted`): clear its rows in every table.

## 11. The slices

Each slice ends with its tests passing, `npm run check` clean and its work committed on the build's branch. Georges then merges and applies it when he wants to look, on a phone too. A builder never applies. "Carries over" names trial tests to rewrite as plain assertions.

### Before slice 1: stored shapes first

Once a slice has run in Georges's Pi, a stored shape changes only with a version bump and a migration. So:

- Done: the `handle` kind was tried first (section 4), since the choice between the kind and the list fixes columns of `runs` and `actions`.
- Declare every stored definition of section 3 in slice 1, also the tables that only later slices use.
- Add the `shared/` helpers and the `AGENTS.md` line of the first page here too: every slice needs them.

### Slice 1: the room

The channel kind, the store, posting and reading, threads, the view, the sidebar group, unread. It proves:

- replies keep their order, and one to a missing thread is refused;
- a long list loads its earlier messages and keeps its place;
- a channel with messages starts unread for someone new, an empty one doesn't, and one's own message shows no dot;
- a project member sees the project's channels in the group;
- deleting a channel clears its rows.

Carries over from `plugins/trialroom/test/`: `access.test.ts`, `composer.test.ts` (draft, refused message), `jumps.test.ts` (a).

### Slice 2: the run

Handles first, then kick-off, the outbox, the worker part, the standing and the card. It proves:

- a renamed handle works in an old message, a disabled one is refused, and no session's composer offers one;
- an Editor's message starts one session; a Participant's is refused and kept as a draft;
- a reply that names a handle in a thread without a run starts the run there, and the session is told what was said before;
- an agent's post that names a handle starts nothing;
- the sixth run is refused, also when two are posted at once;
- the first request carries the handle's instructions;
- the card shows starting, working, needs you and settled, and opening the channel starts no worker;
- a message not yet taken up keeps the card working, and one waiting behind a Stop doesn't;
- a killed worker is noticed and its run finishes;
- a restart leaves no run in `starting`.

Carries over from `plugins/trialbridge/test/`: `watching.test.ts`, `worker-life.test.ts`, `handles.test.ts`, `kickoff.test.ts` (a) and (b). From `plugins/trialroom/test/`: `jumps.test.ts` (g), and "offers no handle…" in `composer.test.ts`.

### Slice 3: answers and follow-ups

It proves:

- an answer is posted once, also across a restart, and "I asked a helper" is skipped;
- an answer to someone writing in the session isn't posted, and one to both is;
- an answer after another agent's message goes to the thread;
- a helper's result reaches the thread although someone wrote in the session meanwhile;
- the channel's answer is still the one posted when someone writes in the session right after it;
- an answer more than 100 entries after its question is found;
- with `link`, the answer's words never reach the page;
- a failure and a Stop each post one line;
- a reply with the handle carries the digest, without the words of those who may not send;
- a reply without it reaches no agent, and another handle is refused.

Carries over: `plugins/trialbridge/test/kickoff.test.ts` (c) and (d).

### Slice 4: agents

It proves:

- a post without an audience or over its limit is refused, and one for agents raises no dot;
- a subagent isn't offered the tools for buttons or declaring;
- two presses at once start one thing;
- a press without the role is refused and leaves the button open;
- buttons and declarations go when the session works again.

### Slice 5: back and forth

It proves:

- the chip opens the channel at its message, for a member and for a guest of that session;
- the thread beside the session takes a reply, survives a reload and raises no mark;
- the row's menu item shows only where the reader may open the channel;
- an answer's link opens the session at that answer.

Carries over from `plugins/trialroom/test/`: `jumps.test.ts` (b) to (e), except the "+" menu test, and `guests.test.ts`.

### Slice 6: work from a Global channel

The message names one project with Pi Roam's workspace mention, and the session is made there with the person's rights there. Tried with real sessions, and it holds. It proves:

- the session is made in the named project;
- no project, two, or one where the person isn't Editor is refused;
- the thread gets the state and the link, not the answer.

## 12. Known limits

**What the card can't know**

- A process left behind (`nohup`) shows only if the agent declares it.
- Work handed to another session looks settled until the answer comes back.
- While only a subagent works, `SessionControl.stop` answers `{ stopped: false }` and the subagent goes on.

**Answers**

- An answer to an agent that wrote unasked can reach the thread.
- So can the result of work that someone started by typing in the session, when it comes back from another session after a settling.
- If someone in the session starts a helper within the quiet after the thread's own answer, the helper's result goes to the thread. It is the other side of the rule that saves a helper's result for it.
- After a failure or a Stop, the next thing answered in the session goes to the thread, even if it has nothing to do with it.
- The result of work handed to another session is lost to the thread if it comes back in a stretch in which someone only typed in the session.

**Buttons**

- A follow-up that can't be delivered after all has already taken the buttons and the declaration that stood before it.

**The menu of a session's row**

- "Open channel thread" is late for a guest who gets a role on a session: it comes with the next change of the list behind it.

**A Global channel**

- A message there that names a project tells everyone in this Pi its name.
- An agent's button can't start new work there. One for the work of its own thread can be offered.

**The page**

- Pi Roam's own groups after `@` can't be turned off. On a bare `@`, people, workspaces and thinking levels come above our handles.
- In a Global channel the same project can stand in two groups after `@`: Pi Roam's "Workspaces" and our "Start work in". Either names it.
- A guest of one session gets no "Channels" group; the thread pane is their way in. Someone with a role on the channel alone can't open its sessions.
- At a phone's width, Enter adds a line, and after a second mention the next word lands before the added space, as in Pi Roam's session composer.

**Who reads what**

- An answer can be read by everyone who can read the channel, also someone its session shuts out. `link` is the setting for that.
- What is said in a thread that starts work goes into its session, which everyone in the project can open by default, also someone the channel's roles shut out. The session's name comes from the message.
- The channel's name stands in the text the agent reads, so whoever reads the session can learn it, also without a role on the channel.

**Never tried**

- A crash between making a session and recording it. It may leave a session no card knows.
- A request that expires or is withdrawn while the worker sleeps. The server now asks for its outcome, so the card should follow.
- A real model's timings, a real phone, and many cards at once.

## 13. Where to start from

**Keep, from `plugins/trialbridge/`**

- `standing.ts`, `answers.ts`, `sessions.ts`: with the changes above.
- `own.ts`, `watching.ts`, `worker.ts`.
- `bridge.ts`: its shape.
- `store.ts`: only the idea of one row per session.
- `test/world.ts`: the recorder and the test project.

**Keep, from `plugins/trialroom/`**

- `spot-route.ts`, `posting.ts`, `store.ts`, `mark-seen.ts`, `session-card.tsx`.
- `mention-types.tsx`: change the chip's target, and drop people the built-in list has.
- `said.tsx` without `BuiltInProbe`, and `session-parts.tsx` without the header item.
- `test/world.ts`: a project, a channel, sessions and a scripted model in one call.

**Throw away**

- `plugins/trialbridge/`: `contract.ts`, `messages.ts`, `test/probe/`, `test/gap.test.ts`.
- `plugins/trialroom/`: `thread.tsx`, `origins.tsx` and `Origins` in `server.ts`, `trialroom.module.css`.
