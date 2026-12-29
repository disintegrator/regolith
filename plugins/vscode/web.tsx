import { defineFacet, Translations } from "@earendil-works/pi-roam/v1";
import { CodeIcon, command } from "@earendil-works/pi-roam/v1/web";
import { composerPart, SessionParts, sidePart } from "@earendil-works/pi-roam/v1/web/transcript";
import { isMobile } from "./browser.ts";
import { ChooseWhere, OpenChange, OpenFolder, OpenOtherFile, OpenShownFile, VsCodePane } from "./contract.web.ts";
import { messages } from "./messages.ts";
import { vscodePlugin } from "./plugin.ts";
import { VsCodeButton } from "./vscode-button.tsx";
import { VsCodeCommands } from "./vscode-commands.tsx";
import { paneRoute, VsCodePaneView } from "./vscode-pane.tsx";

export default defineFacet((_host, self) => {
	self.contribute(Translations, messages.translations);
	// VS Code runs on no phone or tablet: a link there would go nowhere. A narrow window on a desktop keeps it all.
	if (isMobile(navigator)) return;
	composerPart(self, { slot: "footer", part: vscodePlugin.id("open"), component: VsCodeButton });
	self.contribute(SessionParts, [
		sidePart({
			token: VsCodePane,
			title: messages.message("title"),
			icon: CodeIcon,
			component: VsCodePaneView,
			route: paneRoute,
			commands: VsCodeCommands,
		}),
	]);
	for (const each of [OpenFolder, OpenShownFile, OpenOtherFile, OpenChange, ChooseWhere]) command(self, each);
});
