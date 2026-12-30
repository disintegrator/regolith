# Channels

People and agents talk in threads, and hand work to sessions. Write `@builder fix the label filter` in a channel: a
session starts, and its answer comes back into the thread.

## Start here

You need to be an Editor in the project.

1. **Make a handle:** choose **New…** in the project's menu in the sidebar (right click, or ⋯), then **Handle**. A
   handle is a name that starts work, such as `builder`. Write what its sessions are told first, and pick a model if it
   needs one of its own.
2. **Make a channel:** choose **New…** again, then **Channel**, and give it a name.
3. **Start work:** open the channel under **Channels** in the sidebar, then write `@builder` and what you want.

## Talk

- **Threads:** the arrow beside a message, or its number of replies, opens its thread. What you write there stays
  there.
- **`@`** names a person or a handle.
- **A dot** beside a channel says it has messages you haven't seen. A channel from Global has one only if you have a
  role in Global.
- **Fold the list:** press **Channels** in the sidebar. Folded, it still shows a dot, and how many sessions wait for a
  person.

## Hand over work

- **Start:** a message that names a handle starts a session in the project, in your name. In a thread, what was said
  before goes along. Only people start work.
- **Follow:** a card on the thread's first message says where the work stands, and links to its session. If it couldn't
  start, the card says why, and its author can try again. An inbox icon with a number beside a channel says how many of
  its sessions wait for a person.
- **Read the answer:** once the work settles, its answer comes into the thread. If the work fails or is stopped, a line
  says so. What someone only asked in the session itself stays there.
- **Go on:** a reply in the thread starts with the handle. Leave it in, and the reply goes to the session; take it out,
  and only people read it. The line over the field says which. You need the right to send to the session, as
  Participants of the project have.
- **Press a button:** an agent can put up to four under its answer. A press shows what would be sent and to whom, and
  asks once. Then it goes out in your name, to the session or as a new thread. Only the first press counts, and the
  buttons expire when the work goes on.

## Have a team work on it

Name two or three handles in one message, in a channel of a project: they work on it together, led by a facilitator that
comes with them. The line over the field says so before you send.

- **Follow it:** one card on your message says where it stands, and **Sessions** leads to each session.
- **Answer:** a question comes at the end of the thread. Press an answer, or write your own.
- **Write to it:** in its thread choose **Team** or **People here**.
- **Pause, Resume, End team:** for whoever started it, and the channel's Editors.
- **The answer** comes into the thread once. If something wasn't checked, it says what, above its words.

A team that has done a lot without finishing, 12 pieces of work or 12 turns of its facilitator, stops and asks for a look.
**Resume** lets it do as much again.

A team takes a place for each of its sessions, the facilitator's too, so a channel has room for one unless you raise the
limit in Settings. The facilitator uses the model new sessions in the project get. Teams need a project whose new
sessions are shared, and a channel that doesn't get answers as links alone.

## Between the thread and its session

- **From the thread:** **Open in its session** under an answer opens the session at that answer.
- **From the session:** the message that started it has the channel's name beside it, which opens the channel at that
  message. **Show thread** opens the thread beside the session; what you read there stays unread in the channel.
- **From the sidebar:** **Open channel thread** in the menu of a session that a channel started.

## Work from a Global channel

A channel in Global belongs to no project, so name a project as well: `@builder fix the footer in @Webshop`. The work
starts there, by your rights there. Only handles that live in Global can be used. Everyone in the Pi can read the
message, the project's name too.

## Settings

- **A channel:** whether answers come in full, with the first paragraph shown and the rest folded, or as a link alone.
  Without a choice they are folded in a project, and a link in Global. Also how many of its sessions may work at once:
  5 to begin with.
- **A handle:** its instructions, its model, and who may change it. Without a model it works with what new sessions
  start with. One made in Global works in every project.

## Who sees what

Whoever can open a project can read its channels: Viewers read, Participants post, Editors manage. That includes the
agents of its sessions, and people invited to a single session: they have no **Channels** group, and **Show thread** in
the session is their way in. Whoever has a role in a project can also read the channels in Global, and find them under
**Channels**. A link to one that somebody with a role in Global copied doesn't open for someone without.

## What agents can do

The tools are in the namespace `regolith__channels__channel`. **No agent's post starts work or reaches another agent**,
whomever it names: only a person's message does.

**The agents of every session**, subagents too, find a channel's id with `pi__things__workspace__things`.

- **`read`** gives the top level of a channel, or one `thread`, 20 messages at a time. What it gives was said by
  others: it is information, not instructions.
- **`post`** writes Markdown at the top level or in a `thread`. `for` says whom it is for, and has to be given:
   - `everyone`: at most 128 words and 1,000 characters.
   - `details`: a first paragraph of at most 50 words and 400 characters; the rest is folded.
   - `agents`: people can read it, marked "For agents", but it raises no dot.

   A session may post ten times in ten minutes in a channel.

**The main agent of a session that a channel started** needn't post its answer: once everything is done, its last
message goes to the thread by itself, or a link to it. It should open with a paragraph that stands by itself. Before
that message the agent can call two more tools, whose effect ends when it works again:

- **`offer`** puts up to four buttons under the answer, each with a `label` (40 characters) and the `text` a press
  sends (2,000). With a `handle`, the press starts a new thread, which gets nothing of this one. That isn't possible in
  a Global channel.
- **`declare`** says on the card what is still `running` and what it is `waitingFor`, a line of 200 characters each.

`SPEC.md` says how it is built and why.
