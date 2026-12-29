// roam-test: server page-tests/channels/server.ts
// A component on a page of its own, against this plugin's real server part.
import { it } from "node:test";
import { componentPage } from "@earendil-works/pi-roam/v1/testing/component";
import { Button } from "@earendil-works/elanor-react";
import { useAction, useThing } from "@earendil-works/pi-roam/v1/web";
import type { WorkspaceId } from "@earendil-works/pi-roam/v1";
import { type ChannelId, ChannelKind } from "../../plugins/channels/contract.ts";

const READ = ["messages"] as const;

function Channel({ workspace, channel }: { readonly workspace: WorkspaceId; readonly channel: ChannelId }) {
	const hold = useThing(ChannelKind, workspace, channel, READ);
	const held = hold.kind === "ready" ? hold.held : undefined;
	const action = useAction(held);
	if (held === undefined) return null;
	const say = () =>
		action.run((ctx) => held.can.write!.post({ root: 0, parts: ["Hello"], audience: "everyone" }, ctx));
	return (
		<>
			<Button onClick={say}>Say</Button>
			{held.data.messages.rows.map(({ n, parts }) => (
				<p key={n}>{`${n}: ${JSON.stringify(parts)}`}</p>
			))}
		</>
	);
}

it("shows a message once the server took it", async () => {
	const page = await componentPage({ as: "participant" });
	const channel = await page.make(ChannelKind, { name: "general" });
	page.render(<Channel channel={channel} workspace={page.team} />);
	await page.user.click(await page.screen.findByRole("button", { name: "Say" }));
	await page.screen.findByText('1: ["Hello"]');
});
