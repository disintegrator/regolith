import { channel } from "node:diagnostics_channel";
import { Socket } from "node:net";

// 1 Mbit/s in both directions. Browser emulation does not model CPU or guarantee transport-level pacing.
export const phoneNetwork = { latency: 200, downloadThroughput: 125_000, uploadThroughput: 125_000 };

// Resource Timing gives the compressed body split but only estimates HTTP header sizes. Separately count
// TCP payload at this test server's new sockets, including upgrade, framing and application traffic.
export function countTraffic() {
	const sockets = new Map<Socket, number>();
	const connections = channel("net.server.socket");
	const accept = (event: unknown) => {
		if (typeof event !== "object" || !event || !("socket" in event)) return;
		if (event.socket instanceof Socket && event.socket.localPort !== undefined)
			sockets.set(event.socket, event.socket.localPort);
	};
	connections.subscribe(accept);
	const read = (port: number) => {
		let down = 0;
		let up = 0;
		let count = 0;
		for (const [socket, here] of sockets) {
			if (here !== port) continue;
			count++;
			down += socket.bytesWritten;
			up += socket.bytesRead;
		}
		return { connections: count, down, up };
	};
	return {
		read,
		since(port: number) {
			const prior = read(port);
			return () => {
				const { down, up } = read(port);
				return { down: down - prior.down, up: up - prior.up };
			};
		},
		close: () => connections.unsubscribe(accept),
	};
}
