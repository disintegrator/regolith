// For the tests: a session inside a view of another plugin's, as a grid of sessions shows it. Its composer alone (a
// card), without the session's area, tabs or address; and its whole frame (a card enlarged).
import { defineFacet, plugin, sessionOf } from "@earendil-works/pi-roam/v1";
import { type WorkspaceViewProps, workspaceView } from "@earendil-works/pi-roam/v1/web";
import { SessionFrame } from "@earendil-works/pi-roam/v1/web/coding";
import { useMainConversation } from "@earendil-works/pi-roam/v1/web/sessions";
import { SessionComposer } from "@earendil-works/pi-roam/v1/web/transcript";

const embedder = plugin("regolith.vscode-embedder");
const messages = embedder.messages({ en: { card: "Card", frame: "Frame" } });

export default defineFacet((_host, self) => {
	workspaceView(self, { id: embedder.view("card"), title: messages.message("card"), component: Card, read: [] });
	workspaceView(self, { id: embedder.view("frame"), title: messages.message("frame"), component: Frame, read: [] });
});

function Card({ workspace }: WorkspaceViewProps<readonly []>) {
	const session = sessionOf(workspace);
	const main = useMainConversation(session);
	return main.kind === "ready" ? <SessionComposer conversation={main.main} session={session} /> : null;
}

function Frame({ workspace }: WorkspaceViewProps<readonly []>) {
	return <SessionFrame session={sessionOf(workspace)} />;
}
