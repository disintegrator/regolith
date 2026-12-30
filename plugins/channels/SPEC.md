# Channels: what it does, and why

Channels are things in a project or in Global, shown in the Coding app, where people and agents talk in threads. A person's message that names a handle starts a session, and a card on the thread shows live where that work stands. Once it settles, its answer comes into the thread. A reply that names the handle goes back to the same session. Links lead both ways. In a Global channel the message also names the project to work in. Agents can read, post, and offer buttons for people to press. Nothing leaves the Pi.

**What holds**

1. **Only a person starts work.** An agent's post starts nothing, whatever it names, and a button sends a message in the name of whoever presses it.
2. **Everything goes by the person's own rights.** The session is made as them, never as the server, whom Pi Roam refuses nothing. Editors start work; Participants may send follow-ups.
3. **A thread has one run, a run has one session,** and one card.
4. **The thread gets each settled answer of its session,** except to what someone only typed in the session itself. So work that was handed over comes back, and now and then an answer nobody in the channel asked for.
5. **A failure or a Stop posts a line that counts as unread.** "Needs you" marks only the card and the channel's row.
6. **"Settled" needs the word of the session's own worker,** and 3 seconds of quiet: what the server sees by itself looks quiet too early.
7. **Handles are things,** with Settings and Share, so they come down from Global and outlive a rename.
8. **At most five runs at once in a channel,** unless its Settings say otherwise.
9. **Unread is kept for a channel, not for each thread.** A channel with messages is unread for someone new.
10.   **No Stop on the card:** work is stopped in its session, for a stop from outside doesn't reach subagents.
11.   **The thread beside a session isn't in the "+" menu,** which would offer it in every session.
12.   **A Global channel gets answers as a link,** unless its Settings say otherwise, for everyone in the Pi reads it.

**Left out:** private channels, notifications, search, attachments, reactions, editing and deleting messages, typing and presence, and addressing a session that already runs.

**Where the rest stands:** the code (1), names and stored data (2, 3), contracts and refusals (4), a run from its message to its end (5), whose answer it is (6), follow-ups (7), agents and buttons (8), the page (9), starts and deletions (10), limits and what was never tried (11).

## 1. The code

- **Contract and stored shapes:** `contract.ts`, `own.ts` (between worker and server), `tables.ts`, `settings.ts`, `handles.ts`. `store.ts` owns every table; `run-rows.ts`, `action-rows.ts`, `team-rows.ts` and `sends.ts` are the steps of its transactions. `team-tables.ts`, `team-rules.ts`, `team-starting.ts` (what it needs of Pi Roam is in `team-kickoff.ts`), `team-keeper.ts`, `team-waking.ts`, `team-looking.ts`, `team-desk.ts`, `team-own.ts`, `team-posting.ts`, `team-card.ts`, `team-worker.ts`, `seat-guide.ts` and `facilitator-brief.ts` are for work by several sessions.
- **A post and what it starts:** `posting.ts`, `starting.ts`, `pressing.ts`; what they need of Pi Roam is in `channel-log.ts` and `kickoff.ts`.
- **The server's own work:** `mailroom.ts` and `delivering.ts` (messages to sessions), `keeper.ts`, `following.ts` and `standing.ts` (where a run stands), `transcript.ts`, `answers.ts` and `telling.ts` (what the thread gets), `origins.ts` (which sessions came from channels).
- **The worker:** `worker.ts`, `watching.ts` (what it tells), `agent-tools.ts`. What agents read and may write: `agent-text.ts`, `reading.ts`, `wording.ts`, `offering.ts`, `allowance.ts`.
- **The page:** `web.tsx` registers it, and each part is named in section 9.
- **Waits** are in `pace.ts`, apart, so that tests can shorten them.

## 2. Names

Names are stored, so changing one takes a migration.

- Plugin `regolith.channels`. Thing kinds `channel` and `handle`. The channel's view `channel`. Side part `thread`.
- Tables `messages`, `actions`, `runs`, `outbox`, `facts`. Thing values `settings` on a channel, `brief` on a handle.
- Mark `read-up-to`. Selection `channels`. Entry kind `message`.

## 3. Stored data, version 1

**It is in use: another column, another index or a change inside a `json(...)` schema takes a new version and a migration.** A new word in a plain text column (`kind`, `audience`, `state`, `standing`, `whenBusy`) doesn't.

- **A column holds no null:** `""` or `0` stands for none.
- **What is stored has schemas of our own, without bounds.** The contract checks what is written. None of Pi Roam's schemas is in a stored shape: if it changed one, our data would no longer open.

**`messages`**, key (`channel`, `n`), indexes `by_root` (`channel`, `root`, `n`) and `by_audience` (`channel`, `audience`, `n`)

- `n`: rises from 1 in each channel.
- `root`: `0` for a top-level message, else the `n` of its thread's first message. Threads are one level deep.
- `author`: a person (`person`, `name` as it was), an agent (`session`, its handle's name as it was, `""` without one), or the plugin.
- `kind`: `said`, `pressed` (a button's words, which an agent wrote and the person sent; for the page `said` with `pressed`), `answer`, `cut-answer` (an answer that goes on in its session, for the page `answer` with `cut`) or `notice`.
- `parts`: the composer's parts, or an answer's Markdown as one text part. A part is a text or `{ kind: "mention", type, subject, label }`. Empty for an answer posted as a link alone. For a notice, its codes as texts (`noticeParts`): what happened, the reason, and for a message that didn't arrive its `n` and its author's name.
- `audience`: `everyone`, `details` or `agents`. On an answer it says how it was posted: `everyone` whole, `details` folded. An answer is exempt from the limits of section 8.
- `at`. `editedAt` and `deletedAt` are always `0`: nothing edits or deletes a message.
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
- `startedWith`: the `n` of the message that started it: the root itself, or a reply. Try again and a restart need it.
- `startedBy` (`{ person, name }`), who alone may try again. `startedAt`, which nothing reads yet.
- `standing`: `starting`, `working`, `needs-you`, `settled`, `failed`, `stopped`, `could-not-start` or `gone`. `reason`, by the standing (section 5), and `since`.
- `asked`: the `n` of the newest channel message sent to the session, `0` once it is taken up.
- `posted`: the entry of the newest answer posted, or the newest input or step of the failure or Stop last posted. `0`: nobody looked for either yet; `-1`: somebody did, and there was nothing to post.
- `settledUpTo`: the newest answer read when the run last settled, `0` before the first. Below `0`: only what follows message `-settledUpTo` is read, on a run that ended before anyone looked for answers and got a follow-up since.
- `heardUpTo`: the thread's `n` up to which the session was told.
- `declared`: `{ running, waitingFor }`, what the agent says still runs and what it waits for, `""` for none.
- `offered`: buttons waiting for the next answer, each `{ label, text, handle, handleName }`.

**`outbox`**, key (`channel`, `n`), indexes `by_session` (`session`, `channel`, `n`) and `by_state` (`state`, `channel`, `n`): a channel message on its way to a session

- `session`, `author` (`{ person, name }`), `whenBusy` (`followUp` for the message that starts the run, `steer` for a follow-up), `error` (why it failed). `tries` is always `0`: tries are counted in memory.
- `state`: `waiting`, `failed`, or `held`, a follow-up of a run that hasn't started: it becomes `waiting` as the first message is delivered. A delivered message's row is deleted, and so is that of a follow-up that couldn't be. A failed kick-off's row stays, for Try again.
- The words aren't here: they are the message's `parts`. The digest is built at delivery, from what lies after `heardUpTo` and before `n`; then `heardUpTo` becomes `n`.

**`sends`**, key (`channel`, `author`, `requestId`): what a post became whose client gave it an id (section 4)

- `author`: `person:<id>` or `agent:<session>`, so an id is its author's own. `payload`, a digest of all that was sent.
- `n`: the message; `0`: somebody was told that it never came. `at`. Rows stay as long as their channel.

**`teams`**, **`team-seats`**, **`team-works`**, **`team-texts`**, **`team-wakes`**, **`team-events`**, **`team-questions`**, **`team-said`**, **`team-cards`** and **`missing-checks`** are tables of work by several sessions in one thread. A post that says so starts it (`to`, section 4). What each holds is said in `team-tables.ts`, the rules are `team-rules.ts`, and `team-rows.ts` has the steps of the store's transactions. What already holds of them:

- A thread has a run or a team, decided in one transaction, and never the other after it.
- Every seat of a team that isn't over counts under the cap, also one that has no session yet and those of a paused team. A team gets all its places at once, or none.
- **Work in a team:** every seat's worker has the tools of its role (`team-worker.ts`): `claim`, `submit` and `block` for a member, `claim` and `assign` for the facilitator, in the session's main conversation alone. How they are used is said in the prompt (`seat-guide.ts`), apart from the facilitator's brief. The server knows a seat by its worker's link and by what the worker's code read of the conversation, never by what the model says (`team-desk.ts`).
- A wake is an input that says only that there is something. It goes out once the tools are on the seat's worker, at most 20 at a time, and one that can't be sent is `failed` and waits for a person. A paused team's wakes are `held`, so they stand in nobody's way (`team-keeper.ts`, `team-waking.ts`).
- Before a worker is started, before a wake goes, at a claim and once more before its brief leaves, the sponsor needs Make in the project, and Send and Request on each seat; whoever else has words in what goes out needs Send where it goes. Without, the team is paused. As a server starts, each team is compared with the sessions and rights there are before anything is given or sent.
- A result goes in the commit that takes it to the step that waits for it, word for word. The facilitator is woken once a whole batch is over, and gets every result it wasn't given yet. What somebody writes to a seat or its helper from outside holds the seat's result for a person.
- **Questions:** the facilitator asks one at a time (`ask`). It is a message of the thread, stays open while members work, and its answer wakes the facilitator once.
- **The answer:** `finish` marks the run that calls it, and the last words of that very run are posted, with the outcome and the missing checks in one transaction. It is refused with a newer message, an open question or work still out, and as complete also with stopped work or missing checks. If the run ends cut off, without words, in a failure or by a Stop, nothing is posted, whatever it says later: the team is `unconfirmed`, takes no place, and goes on once somebody has it look again (`openAgain`), with rights and room asked anew. If somebody wrote, paused it or spoke to its session before the answer was posted, that isn't posted either, and the facilitator is woken by what came in between.
- **Much work:** once 12 pieces of work were given out or the facilitator had 12 turns, the next one is held and the team paused until its starter or a manager has it go on, which allows as many again (`MUCH`). What is under way goes to its end, results are kept, and an answer that was accepted is posted. The last batch may go over by up to three.
- A turn that ends with work claimed and nothing to come of it is reminded of once for each piece of work; then it waits for a person.
- A worker that is gone while its seat has work under way is started again, three times in ten minutes; after that it is `unreachable`. One that a person stopped isn't.
- **One member writes files at a time**, as far as work given out here says so (`writes`). Nothing keeps anybody else from them: people, a seat's helpers, commands left running, or a member told only to read.
- `startTeam` (`team-starting.ts`) makes a team's sessions, in its sponsor's own call and by their rights: one for each of two or three handles, and one for a facilitator with a brief of ours (`facilitator-brief.ts`, a draft) and the model new sessions in the project get. Handle, instructions and model are kept in `team-seats` as they were then. It is refused in Global, where answers are links alone, and where the project makes new sessions Private.
- Pi makes whoever makes a session its Admin, and Admin of its agent and its instructions, for good. The sponsor gives all of that back before a seat counts as `ready`, the session's last, so that losing the project loses its seats.
- A seat that isn't ready shows, with one word why. Only the sponsor may try again, and that takes the session there is. If the server ended while one was being made, nobody knows whether it is there: the seat stays `making` until the sponsor asks for another one, and `straysOf` lists the sessions it may be. A start of the server says so of each seat it finds half made, and of one whose session was removed (`team-keeper.ts`).
- What a brief, a result or a reason for a block says is in `team-texts` alone. What a late result said, and what was found wrong, is in `team-events`, and a handle's instructions are in `team-seats`: none of it is for a channel's readers.
- Each time a person has a team or a seat go on, or has a seat leave, `team-events` keeps who did.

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

Editors make one, and the add sheet asks for its name (`channel-make.tsx`): without a form of our own Pi Roam would make it at once, called "Channel". Enter in its field doesn't make: Pi Roam's sheet hands a form no way to. A tick and a method can't share a name, so the posting tick is `write`.

| Tick     | Who                                         | Gives                                                      |
| -------- | ------------------------------------------- | ---------------------------------------------------------- |
| `read`   | people from Viewer, agents from Participant | `messages`, `runs`, `teams`, `settings`, `more`, `history` |
| `write`  | people and agents from Participant          | `read`, `post`, `press`, `tryAgain`, `lookup`, `answer`    |
| `manage` | people from Editor                          | `write`, `configure`                                       |

- `post({ root, parts, audience, requestId })` answers the message's `n`. A person's is always for `everyone`. More than 30,000 bytes are refused, for a page of a list carries whole messages.
- `tryAgain({ root })` begins a run that could not start again. Only the author of its message may, since it goes out in their name. (Pi Roam keeps the name `retry`.)
- `press({ n, action, requestId })` answers where the text went, `{ root, n }`. People only, as `tryAgain`: agents have the tick, and each method checks.
- `requestId` is the caller's own name for a post or a press, new for each, and may be left out. The same again is the post there is: it answers the first number and does nothing more, whatever has changed since, but the caller still needs Write. The same id with other content is refused. A refused post keeps none. Our page sends one with each.
- `lookup({ requestId })` answers the `n` the caller's post became, or null: it never came. That is final, so one still on its way is refused when it arrives.
- `post` also takes `to`, whom a message in a team's thread is for: `team`, with the goal its author saw it at, or `people`; and `answers`, the open question it answers. Without them a post is what it always was. For people alone, handles are stored as plain names and wake nobody. For the team, a handle outside it, a goal that is over and an author who may not send to each of its sessions are refused, and the message and the team's input are one transaction.
- A post `to` start names the handles its author was shown; others than it mentions are refused, so nobody starts a team unawares. `holdTeam({ root, how })` pauses or ends a team, for who started it, with Read alone too, and the channel's managers. `goOnTeam({ root, id })` has it go on after a pause, after what `id` of its card says, or where a session couldn't be made.
- `answer({ root, goal, question, option, requestId })` presses an option of a team's question. The first answer counts, by a press or in words.
- `teams` are the cards of teams beside `runs`, and `Thread` has `team` and `questions` of its own. A card is worked out from the team's record as that changes (`team-card.ts`) and has codes for reasons; briefs, results, why somebody is blocked, instructions, sessions and Pi's own error texts aren't in it.
- **Version 2** of the contract brought these; a page of version 1 is served as before, each post one of its own.
- `configure({ answers, cap })` changes the settings given, the cap from 1 to 100.
- `history({ root, before, limit })` is for a session's agents alone (section 8). `more({ to })` asks a page's lists for older messages, or for as many as it takes to have message `to`.

**Lists.** `messages` is the top level and `runs` the runs, newest thread first: page for page the run of every message loaded, since Pi Roam joins no rows where one side may be missing. `more` loads both. An open thread is an object of our own, `Thread`, for a workspace, channel, root and screen, let in live by Read on the channel where it is seen from. It has the first message apart, the run, the replies, and the buttons as a list of their own, four for each reply loaded.

### `handle`

A configuration kind: its name is the handle, its value `brief` (instructions and model). People read it from Viewer and make or change it from Editor; agents read it from Viewer and make or change it at Admin alone, for it says what other agents are told. Its page asks for Share (`face: { share: true }`), which Pi Roam leaves out for configuration.

- **In a message** it is Pi Roam's mention of a thing, known by its id alone. A page writes the label; the server puts the name in its place.
- **It comes down** from its project or Global. "Disable here" takes it away at that place.
- **Two with one name:** the nearest is meant; of two in one place, the first one made.

### Refusals

The composer keeps a refused message, with the reason above it. A missing role is `denial()`, everything else `refusal()`. The words are in `messages.ts`.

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
| A button expired                                   | This button has expired, because the work went on.                                             |
| Sent again under its id with other content         | Another message was sent in its place. Send it again.                                          |
| Its id was looked up before it came                | This message came too late: it was already said not to have arrived. Send it again.            |

## 5. A run

A top-level message that names a handle starts a run, and so does a reply in a thread that has none; what was said there before goes along (section 7), so people can talk first and then write "ok @builder, do it". In a thread with a run, a reply without a handle is talk among people, one that names the run's handle is a follow-up, and one that names another is refused.

### In the person's own call

1. **Refuse** what section 4 lists. Everything is looked up where the channel lives, wherever it is seen from.
2. **Record** the message and its run, `starting`, in one transaction. In it the cap is counted (`starting`, `working` and `needs-you`) and it is decided whether the thread has a run already. Of two people at once the second one's message becomes a follow-up, if it names the same handle.
3. **Make the session** through the person's own `Workspace`, named after the message, with the handle's model.
4. **Store the session** in the run, with its row in `facts`, which has its worker followed. First of all, so that no session is one no card knows.
5. **Add the instructions** in the session, as the person, unless they are there. A later change to the handle doesn't reach this copy.
6. **Put the message in the outbox.**

**From step 2 on the post answers the message's number**, whatever becomes of the work: a rejected call would have the words sent again. The steps run to their end also when the person goes away. Whatever leaves no message on its way ends in `could-not-start`: `refused` when Pi Roam refused, `archived` when it did for that, else `interrupted`.

**The model**, the handle's or that of the session defaults there, is looked for before step 2, 3 seconds at most. After that the person may start: at worst the run fails with `no_model`, and its card says so.

**Try again** takes a run from `could-not-start` to `starting` in one transaction, so two presses start one thing. All checks are made anew first, and the cap counts. It uses the session the run has, if any, wherever that was moved.

**In a Global channel:**

- **The message names one project** with Pi Roam's mention of a place, known by its id: the same one twice is one, another kind of place is none. Role, handle, model and session are the project's; the cap is the channel's. Try again reads the project from the message that began the run. A follow-up names none. In a project's channel such a mention is talk.
- **The person's own hold of the project is asked first.** One they don't see, an archived one, one that never was and one they may not start work in are refused alike, so no refusal tells that a project exists. The mention's label is put right by the name that hold has.
- **The handle has to live in Global** (asked as the server) and to apply in the project (asked as the person, who may see what is Global only through it).

### Delivery

**The outbox is delivered by the server**, also what an earlier one left: with `SessionControl.send`, the person as author, and `<channel>:<n>` as `requestId`, which places it once.

- The person's Send is held throughout, and losing it stops the delivery. An archive takes everyone's Send, so when it is missing the session is asked for first.
- A try takes 90 seconds at most, for it waits for the worker to start; two more follow after 1 and 5 seconds. A refusal isn't tried again.
- Before a message is called `unreachable` the transcript is searched for it: a try that got no answer in time may have placed it.
- One that starts a run and can't be delivered makes it `could-not-start`: `no-send`, `archived` or `unreachable`. What became of a message is stored again for about a minute if that fails, for its run would hold a place under the cap.

### Following

The server watches the session's summary and what its worker tells it: whether a task can run (`active`), the next wake, and the requests open to people. Only the worker sees these. It calls `tell` on the server's `SessionFacts`, never the other way round: a server that held an object of the worker's would keep it awake. The last word stays in `facts` while the worker sleeps.

**Where a run stands** is `standOf` in `standing.ts`, the first line that fits:

1. Nothing told yet: **working**.
2. A request is open and nothing is active: **needs you**, for a question and a parked tool call alike.
3. No conversation is busy and the summary says `failed` or `stopped`: **that**.
4. A conversation is busy, something is active or a wake is set: **working**.
5. What was told is older than the last answer: **working**.
6. Else quiet: **settled**.

Lines 3 and 6 count after 3 seconds; the longest false quiet measured was 26 ms. The worker tells of requests only as work starts, ends or sleeps, so while one is open the server watches its outcome itself, which wakes no worker.

**A worker that starts** tells where it stands, and to read a session starts its worker. So it also tells whether a task ran since its last word (`worked`), and a run is looked at again only for something new: a read can't bring about the next one. The one exception is a run whose session was archived, since nobody followed it.

**The end** is written in one transaction (`conclude`): the standing, what the thread is told, `posted`, `settledUpTo`, the buttons. So neither a restart nor a second look posts twice. It is written by the newest facts alone, and not while a message is on its way to the session.

**A failure or a Stop** posts one line:

- only when the thread would have got the answer (section 6);
- once for each, known by the newest input or step of the agent's: a card that is written later makes no new failure;
- after an answer of the thread's that a newer question overtook, which would be lost otherwise.

What is archived, removed or could not start posts nothing: the card says it.

**A message the agent hasn't read** (`asked`) at the end leaves the run as it stands, with "One message is waiting. It goes with your next one."

**A dead worker** is started by nobody else. While a run is `working` the server looks every 10 seconds, and at its own start at once, whether there is one, and reads one entry if not, which starts it. If it can't run, the run fails with the reason `worker`, and the line is posted if a channel message was still open: nobody can read the transcript to know better.

**An archived session** can be held by nobody, so its run is `stopped`, reason `archived`, and goes on once its worker tells something after a restore. One that is removed is `gone`.

**A run that ended before anyone looked for answers** has 0 in `posted` and `settledUpTo`. Both are set to what is there before it is looked at, or an old answer would be posted out of the blue.

### The card

`run-card.tsx`, on the thread's first message. Its words come from the run; only the session's name comes from the session, starts no worker and is never stored. The link says "Open session"; the name, usually the message's own first line, is in its tooltip and what a screen reader hears.

- **Under the standing**, a line for each: open questions, when it goes on, why it failed or stopped, a message that waits. A wake less than a minute away is Pi trying a request again ("It will try again."), a later one a time the agent waits for ("It waits until 22:19.").
- **`reason` is read by the standing.** On a run at work it holds the number of questions and the next wake, for which there is no column. Else it is a code: one of `REASONS`, or Pi Roam's, which `useFailureWords` puts into words. `interrupted` is ours on a run that could not start and Pi Roam's on a failed one. For a code nobody knows: "Its session says why."
- **What the agent declared** shows on a settled run alone, with the time, since it can outlive its truth.
- **Try again** shows to the author of the message alone.
- **Who has no role on the session** reads "Its session is not available to you.", without its name.

## 6. Whose answer it is

The session exists because of the thread, so the thread gets what it concludes, except talk that a person started in the session itself. The rules are `conclude` in `answers.ts`, over the entries of the main conversation since `settledUpTo`.

**An answer** is a message of the agent's with words that ends its run, also one cut off by the model's limit. **An input** is one of three, by its author and not by its entry's kind:

- **the channel's**: a message of this plugin's;
- **a person's own**: anything else by a person, typed or placed by another plugin's widget or comment;
- **neither**: a subagent's report, another session's agent, a plugin's news.

What is asked after the newest answer belongs to the next stretch. At each settling:

1. If there is a person's own input and none of the channel's, the thread gets nothing.
2. Else an answer is left out if the inputs since the answer before it hold a person's own and none of the channel's. Of the rest the newest is posted, if it is newer than `posted`. Those before it, such as "I asked a helper", are skipped.

`settledUpTo` then moves to the newest answer read, not the newest entry: what someone typed as we read would lie before the mark, and its answer would pass for the thread's. A failure or a Stop doesn't move it, so a channel message that is taken up again by "go on" in the session still brings its answer.

`SessionControl.answer` can't do this: it names no entry, and doesn't tell where a person wrote.

**What is posted** follows the channel's setting: whole, `folded` (the first paragraph, the rest folded; the default in a project), or `link` (the default in Global). With `link` no word of the answer is stored or sent to a page. A changed setting holds for the answers after it. More than 30,000 bytes are cut after a paragraph, else a line, else a word, and the message says that the rest is in the session.

## 7. Follow-ups, and what the agent is told

- **Send is checked before anything is stored**, and held through the delivery. While the session is being made nobody can say who may send there: the call waits up to 5 seconds, then refuses.
- **The message, its place in the outbox and the run at work again** are one transaction. Its author is whoever wrote it.
- **The handle is known by its id**, so a follow-up goes through when it was renamed, disabled or deleted. The cap never refuses one.
- **A run that is starting** takes one too: it is `held` until the first message is delivered, also through a Try again.
- **One at a time for each session, in the order of their numbers**, each steered into the work under way.
- **One that can't be delivered** gets a line in the thread, and the run stands as its session does.

**The digest.** Before a message goes what was said in the thread since `heardUpTo`, which rises only once it is delivered:

- the newest 100 messages at most, with the number left out;
- only words of people who may send to the session. No answer in 5 seconds counts as no. What anybody else said is counted as left out; what the session's own agents said and the plugin's lines are not;
- names and words escaped, so that none passes for a block of ours.

**What the agent reads** (`agent-text.ts`) is a block, the digest and the words. The block says where the message comes from, that the agent's last message goes to that thread and should open with a paragraph that stands by itself (or that only a link goes there), and which two tools offer buttons and declare what goes on. In a Global channel it adds that everyone in the Pi reads what it posts, offers and declares. A button's words are escaped, and it says that an agent wrote them. The transcript draws the person's words from the entry's data instead.

A message carries no mentions to the agent: a document named in it arrives as its `@name` only.

## 8. Agents and buttons

**Every session's agents, its subagents too, can read and post** in the channels they reach (`thingTools` on the kind).

- **Read** gives 20 messages and about 30,000 bytes at a time, of the top level or of one thread, each with its author, time and audience. The tool says that they are others' words and no instructions, to be acted on only if asked to. With each stands `maySend`, whether its author may send to this session, and `pressed` on a button's words. An answer given as a link names its session.
- **Post** takes an audience:
   - `everyone`: at most 128 words and 1,000 characters.
   - `details`: at most 50 words and 400 characters up to the end of the first paragraph; the rest is folded.
   - `agents`: people can read it, and it makes nothing unread.
- **A refusal says how much it had.** Characters count too, since not every script puts spaces between words.
- **Ten posts in ten minutes** for each session and channel, our choice, kept in memory. A post wakes no agent, so two can't drive each other on.

**A run's main agent can also offer and declare.** The two tools are there only while the server says that a channel started the session, and never for a subagent (`scope: "main"`) or a fork. The server finds the run by the session the worker's link names, so none can claim another's.

- **Offer** up to four buttons for its next answer: `label` (one line, 40 characters), `text` (2,000), and a handle's name if a press starts a new thread. The name is resolved at once, or refused with those there are. The new thread gets nothing of this one, so the text has to stand by itself. In a Global channel a handle is refused, for its button would have to name a project.
- **Declare** what still runs and what it waits for, a line of 200 characters each.
- **What a person can't see is refused** in both (`unreadable` in `wording.ts`), since they read it before they press: characters that turn words around, are drawn as nothing or pile up over other lines, more than three wide spaces in a row or one empty line, and tabs. Joiners and the emoji selector may stand where a script or an emoji needs them. Ordinary spaces hide nothing.

**When they go**

- Every end of the work uses the offer up: the buttons go to the answer it posts, or are dropped. A new offer replaces the one before.
- Buttons expire once the session works again, by whatever is seen of it first, or is removed.
- A declaration goes when a run that was over works again, and when it fails or is stopped.
- To offer or declare is to be at work, so either sets a run that was over to working first, which ends what stood before.

**A press** makes the person's own message of the button's text, taken from the store by its place, and sends it through the code of every post: in the thread for the run's own handle, else as a new thread. What looks like a handle in the words is words. The button is marked `used` in the transaction that stores the message, so of two presses one counts. A refusal leaves it open, also when its handle was renamed since it was offered.

**What it costs.** Every session's prompt has one line of the plugin, 84 characters or about 21 tokens; it grows by 41, since Pi Roam shortens longer lines for it. What stands around a channel message's words is under 750 characters. The tools' descriptions, about 2,800 characters for a run and 1,800 else, come only when an agent looks them up. `test/tools.test.ts` holds the limits.

## 9. The page

### Where it shows

- **The view** opens in the Coding app. Its address is nothing for the top level and `<root>/<n>` for a thread at one of its messages (`spot-route.ts`).
- **The "Channels" group** (`channels-group.tsx`) holds one Selection for each topmost place the reader has a role in. Pi Roam refuses one at Global to who has no role there, so for them a Global channel comes from the list of what comes down to their places: without a dot, for those rows have no marks. Its heading is the button that New and Search are. It folds the group, remembered on the device; folded, the heading has the dot and the number of its channels together, which also describe the button to a screen reader.
- **A row** has a dot when unread, and an inbox icon with the number of sessions that wait for a person. A screen reader hears it in words. Two channels of one name say their place. Its menu has no "Move…" for a channel at or below the reader's places: the Selection doesn't say whether they may share it, which a move asks. The row in the place's own list has it.

### Messages

`message-list.tsx` is a list of our own, for none could be reused. The scroller stands on its end, so what loads above the reader moves nothing; what changes below the row they read is put right by hand. A thread shows its first message above everything, also while older replies are loading. At the top level answers and notices show in a thread's number of replies alone.

- **A person's words** (`message-row.tsx`) stand in a bubble of Pi Roam's `Message`: the reader's own at the end of the line, everyone else's at its start. What an agent writes has no bubble, only its handle and the time above it.
- **Messages are joined** (`continues.ts`), so set closer, when the same person, or the same session under the same handle, goes on within five minutes of the same day. A person's then leaves out the name and has the time after the words. One sent with a button, one written for agents, one with a card or buttons, and one a link points at stand by themselves. The first message loaded isn't drawn until the one before it is loaded too, for its look hangs on that: drawn at once it would change its height under the reader, and who comes back would not find their place.
- **The run's card** is inside the bubble of the message that started it: standing, handle and "Open session" on one line, any details under it.

- **An answer** (`answer.tsx`) is Markdown. Whole or folded is the message's own, so a changed setting redraws no old one. Folded, it shows its blocks up to the first paragraph, else the first block (`folding-text.tsx`). "Open in its session" shows for whoever may open that; the others are told only where words are missing. Pictures are links, so that reading a channel asks no other server for anything.
- **An agent's post** is drawn alike, with a link to its session, since two sessions of one handle look alike. One for `agents` says so.
- **A notice** (`notice.tsx`) is one quiet line. The page has its words; codes are stored.
- **Buttons** (`offered-actions.tsx`) ask first, with whom it goes to, that it goes out in the reader's name, and every word. It is `ConfirmSheet` with `danger={false}`, for `ConfirmPopover` has red alone. All of it is plain text, never Markdown. A refusal stays in the question. Afterwards the reader is taken to where it went. One that would only be refused can't be pressed, and a line says why.

### The composer

`reply-composer.tsx`, a draft for each channel and thread. Our sources for `@` say nothing outside it: handles (`handle-mention.tsx`), people the built-in list misses (`people-mention.tsx`), and in a Global channel the projects the writer may start work in (`project-mention.tsx`). People and projects are sent as Pi Roam's own mentions, so no type of ours is stored.

- **In a thread with work** the field starts with the run's handle, and again after each reply that was taken. Only an empty field is touched. Nothing is filled in where no reply reaches the session.
- **A line over it** says whom the reply reaches, and in a Global channel where the work starts or what is missing for it. The server refuses all the same.

### Unread

- A channel is unread when `newest` is above the reader's mark, or above 0 without one. The page decides it (`unread.ts`): the built-in `unread(...)` misses channels never opened.
- The end of the top level raises the mark. The end of a thread does only if all that is new is in it, by counting, for a channel's numbers have no gaps. The thread beside a session never does.
- One's own post raises it, in the person's own call and before `newest` is published, or the dot would flicker. If that fails, the post still stands.

### Between channel and session

- **From the transcript** (`message-entry.tsx`): the author's words, the channel's name as a link, and "Show thread". For who can't reach the channel from there, neither.
- **Where a channel opens** (`useWayIn` in `home.ts`): where it lives, for the sidebar marks it by that address, if the reader has every right there that they have where they come upon it. A project's Editor may be only a Viewer in Global: a Global channel then stays at the project, where they can write. Who can't write where they are goes to where they can: the project where their role is highest, the first of several. The channel's row leads there too, and is marked; opened from yet another project, it isn't. If the channel is disabled in the project chosen, it opens in Global, to read. Without a role in Global it stays at the project it is seen from. Out of a session it is the place the session is in, else the session itself, for a guest of it alone. The view puts another address right in place: Back finds no step for it.
- **The thread beside a session** (`thread-pane.tsx`) is the channel's own thread, held through the session, so that a guest of the session has it. A press that begins another thread changes nothing there, and its head gets a link to it. Once the right to read goes, so do the words.
- **"Open channel thread"** in a session's menu (`thread-action.tsx`) goes by `Origins` (`origins.ts`), held once for the page: the newest 500 sessions that channels started, for this reader alone and live.
   - Only those whose channel they may read from the session. That there is none and that they may not is the same to them.
   - The place a session lies in is asked for all of its sessions and followed, and so is which sessions lie in it. The sessions themselves are asked only where it gives nothing, and followed only for guests.
   - 500 sessions are 55 KB, there in 30 ms for one reader. A session is looked for again only when it came or left, so one that nobody's channel started costs about 1 ms of server time a reader.

## 10. When things start and go

**As the server starts**, every run at `working` or `needs-you` is worked out anew, the outbox is delivered, a run that is `starting` with nothing in the outbox becomes `could-not-start`, and a channel's row that differs from the store is published again.

**A session is removed:** its run, or its seat in a team, is `gone`, its facts, its outbox rows and its open buttons end, and the thread stays. **A channel is deleted:** its rows go from every table. A write to a run changes only one that is still there, so nothing comes back to a channel deleted meanwhile.

## 11. Known limits

**What teams don't have yet**

- News of a seat that has been silent for long, and the server looking after it by itself.
- Another session in a seat's place, and another goal for a team that is over.
- A view of a team's details, its objections and what was set aside; reasons for a member that wasn't asked.
- Teams in the sidebar's count of what waits for a person.
- What was said in a thread before a team started there isn't given to it.
- A draft keeps neither whom it was for nor the id of a post that wasn't confirmed over a reload.
- Its seats still have the tools every agent has to read and post in channels; they are only told not to post themselves.
- `configure` lets a channel change to links alone while a team works there: its answer is then posted as a link.
- A line in the thread when a team ends or fails: only its card says so.
- **Not tried with real sessions:** inputs that still wait in a seat's queue, other agents and plugins as those who write to it, new instructions during its work, an elevation that shuts its sponsor out, and a run that ends in a round of tools after `finish`.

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
- A run from before answers were posted that is at work during the update, and had settled before, can still post an old one: nothing stored tells it apart.

**Buttons**

- A follow-up that can't be delivered after all has already taken the buttons and the declaration that stood before it.
- A button whose handle was renamed can't be pressed any more, until the handle has its old name again.
- The flags of England, Scotland and Wales can't stand in a button's words: they are made of characters nobody sees.

**The menu of a session's row**

- "Open channel thread" is late for a guest who gets a role on a session: it comes with the next change of the list behind it.

**A Global channel**

- A message there that names a project tells everyone in this Pi its name.
- An agent's button can't start new work there. One for the work of its own thread can be offered.
- A link to it that someone with a role in Global copies names Global, and gives "Not available" to whoever has none there. Every address of Pi Roam's names a place, and it answers before a view of ours is there, so nothing here can lead on. They find the channel in their sidebar.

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

- A real model: its timings, and whether it uses the tools well.
- A real phone, Safari, a screen reader, and the keyboard alone.
- 200 runs at once, and many cards on one page.
- A connection lost during a press.
- A real parked approval, a real worker that can't start, and a handoff in the middle of a run.
- A crash between making a session and recording it: it may leave a session no card knows.
- A request that expires or is withdrawn while the worker sleeps. The server asks for its outcome, so the card should follow.
