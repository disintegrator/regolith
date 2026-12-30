// How long the plugin waits, in ms. A file of its own: a test that needs a real server gives its copy shorter ones.

/**
 * How long a session shows nobody at work and nothing asked before its run counts as settled. The longest such moment
 * seen between a person's answer to a question and the run it starts was 26 ms.
 */
export const QUIET_MS = 3000;

/** How often a run at work is looked after: whether its session still has a worker. */
export const LOOK_MS = 10_000;

/** How long one try to put a message in front of an agent may take: it waits for the session's worker to start. */
export const DELIVERY_MS = 90_000;

/** The pauses before each further try. */
export const AGAIN_MS = [1000, 5000];

/** How long a seat's worker may take, once it is there, until the tools of its role are. */
export const TOOLS_MS = 10_000;

/** How long a session is waited for to say that it stopped. */
export const STOP_MS = 5000;

/** How long a server's answer of who may send to a session is waited for. */
export const ACCESS_MS = 5000;
