// The way out of a line in a channel, such as to a session: small, and grey until it is used.
import { ButtonLink, type ButtonLinkProps } from "@earendil-works/elanor-react";
import { ChevronRightIcon } from "@earendil-works/pi-roam/v1/web";
import styles from "./quiet-link.module.css";

export function QuietLink({
	asks = false,
	...link
}: Omit<ButtonLinkProps, "className" | "density" | "hierarchy" | "iconEnd"> & {
	/** Something waits for the reader there: it has a link's colour at once. */
	readonly asks?: boolean;
}) {
	return (
		<ButtonLink
			{...link}
			className={asks ? styles.link : `${styles.link} ${styles.quiet}`}
			density="compact"
			hierarchy="tertiary"
			iconEnd={<ChevronRightIcon />}
		/>
	);
}
