/** Read incrementally: Content-Length alone is not trustworthy (chunked bodies may omit it). */
export class BodyLimitError extends Error {}

export async function readBoundedText(request: Request, limit = 512 * 1024): Promise<string> {
	const declared = request.headers.get("content-length");
	if (declared && (!/^\d+$/.test(declared) || Number(declared) > limit)) {
		throw new BodyLimitError("Request body is too large.");
	}
	if (!request.body) return "";
	const reader = request.body.getReader();
	const decoder = new TextDecoder("utf-8", { fatal: true });
	let bytes = 0;
	let text = "";
	try {
		while (true) {
			const chunk = await reader.read();
			if (chunk.done) break;
			bytes += chunk.value.byteLength;
			if (bytes > limit) {
				void reader.cancel().catch(() => undefined);
				throw new BodyLimitError("Request body is too large.");
			}
			text += decoder.decode(chunk.value, { stream: true });
		}
		return text + decoder.decode();
	} finally {
		reader.releaseLock();
	}
}
