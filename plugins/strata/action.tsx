import { IconButton } from "@earendil-works/elanor-react";
import type { ComponentProps } from "react";

export function Action({
	label,
	...props
}: Omit<ComponentProps<typeof IconButton>, "aria-label" | "title"> & { label: string }) {
	return <IconButton density="compact" hierarchy="tertiary" aria-label={label} title={label} {...props} />;
}

export function PlaybackIcon({ paused }: { paused: boolean }) {
	return (
		<svg aria-hidden="true" width="1em" height="1em" viewBox="0 0 24 24" fill="currentColor">
			<path d={paused ? "M6 3v18l15-9z" : "M5 4h5v16H5zM14 4h5v16h-5z"} />
		</svg>
	);
}

export function ZoomIcon() {
	return (
		<svg
			aria-hidden="true"
			width="1em"
			height="1em"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth="2"
		>
			<circle cx="10" cy="10" r="7" />
			<path d="M15 15l7 7M6 10h8M10 6v8" />
		</svg>
	);
}
