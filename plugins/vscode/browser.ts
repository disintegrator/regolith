// The computer the browser runs on, by what its browser says of it. Pure.
import type { System } from "./contract.ts";

export type BrowserWords = {
	readonly userAgent: string;
	readonly maxTouchPoints: number;
};

/** Whether it is a phone or a tablet, where VS Code doesn't run. An iPad calls itself a Mac, but no Mac has touch. */
export function isMobile({ userAgent, maxTouchPoints }: BrowserWords): boolean {
	return /Android|iPhone|iPad|iPod/.test(userAgent) || (/Macintosh/.test(userAgent) && maxTouchPoints > 1);
}

export function systemOf({ userAgent }: BrowserWords): System {
	if (/Windows/.test(userAgent)) return "windows";
	if (/Macintosh|Mac OS X/.test(userAgent)) return "macos";
	// ChromeOS keeps its Linux in a container of its own: neither the same system nor another computer.
	return /Linux/.test(userAgent) && !/CrOS|Android/.test(userAgent) ? "linux" : "other";
}
