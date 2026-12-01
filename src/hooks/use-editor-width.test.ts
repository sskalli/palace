import { describe, expect, it } from "vitest";
import { parseEditorWidth } from "./use-editor-width";

describe("parseEditorWidth", () => {
	it("defaults to wide when nothing is stored", () => {
		expect(parseEditorWidth(null)).toBe("wide");
	});

	it("keeps an explicit narrow choice", () => {
		expect(parseEditorWidth("narrow")).toBe("narrow");
	});

	it("treats unknown values as wide", () => {
		expect(parseEditorWidth("wide")).toBe("wide");
		expect(parseEditorWidth("garbage")).toBe("wide");
	});
});
