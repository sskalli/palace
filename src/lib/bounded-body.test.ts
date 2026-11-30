import { expect, it } from "vitest";
import { BodyLimitError, readBoundedText } from "./bounded-body";
it("counts actual UTF-8 bytes rather than JavaScript characters", async () => {
	const request = new Request("http://localhost", { method: "POST", body: "éé" });
	await expect(readBoundedText(request, 3)).rejects.toBeInstanceOf(BodyLimitError);
});
it("rejects oversized declared lengths before reading", async () => {
	const request = new Request("http://localhost", {
		method: "POST",
		headers: { "content-length": "20000" },
		body: "small",
	});
	await expect(readBoundedText(request, 10)).rejects.toBeInstanceOf(BodyLimitError);
	expect(request.bodyUsed).toBe(false);
});
it("limits streamed bodies that omit Content-Length and cancels unread chunks", async () => {
	let cancelled = false;
	const stream = new ReadableStream({
		pull(controller) {
			controller.enqueue(new Uint8Array(8));
		},
		cancel() {
			cancelled = true;
		},
	});
	const request = new Request("http://localhost", { method: "POST", body: stream, duplex: "half" } as RequestInit);
	await expect(readBoundedText(request, 10)).rejects.toBeInstanceOf(BodyLimitError);
	expect(cancelled).toBe(true);
});
it("preserves multibyte characters split across chunks", async () => {
	const encoded = new TextEncoder().encode("é");
	const stream = new ReadableStream({
		start(controller) {
			controller.enqueue(encoded.slice(0, 1));
			controller.enqueue(encoded.slice(1));
			controller.close();
		},
	});
	const request = new Request("http://localhost", { method: "POST", body: stream, duplex: "half" } as RequestInit);
	expect(await readBoundedText(request, 2)).toBe("é");
});
