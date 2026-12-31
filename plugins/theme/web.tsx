import { defineFacet } from "@earendil-works/pi-roam/v1";
import { pageHold } from "@earendil-works/pi-roam/v1/web";
import { useLayoutEffect } from "react";
import icons from "./phosphor.module.css";
import styles from "./theme.module.css";

export default defineFacet((_host, self) => pageHold(self, Theme));

// The root also covers menus and dialogs in portals. Pi's chrome still owns color-scheme.
function Theme() {
	useLayoutEffect(() => {
		const root = document.documentElement;
		root.classList.add(styles.theme, icons.phosphor);
		return () => root.classList.remove(styles.theme, icons.phosphor);
	}, []);
	return null;
}
