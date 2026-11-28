import { describe, expect, it } from "vitest";
import { findLinkAt, isOpenLinkGesture, linkTargetFromHref } from "./extension";

describe("linkTargetFromHref", () => {
	it("maps rendered wikilink hrefs to in-app notes", () => {
		expect(linkTargetFromHref("/notes/abc%20123")).toEqual({ kind: "note", id: "abc 123" });
	});

	it("treats everything else as an external URL", () => {
		expect(linkTargetFromHref("https://example.com/notes/x")).toEqual({
			kind: "url",
			href: "https://example.com/notes/x",
		});
		expect(linkTargetFromHref("/notes/a/b")).toEqual({ kind: "url", href: "/notes/a/b" });
	});
});

describe("isOpenLinkGesture", () => {
	it("requires a primary click with Ctrl or Cmd", () => {
		expect(isOpenLinkGesture({ button: 0, ctrlKey: true, metaKey: false })).toBe(true);
		expect(isOpenLinkGesture({ button: 0, ctrlKey: false, metaKey: true })).toBe(true);
		expect(isOpenLinkGesture({ button: 0, ctrlKey: false, metaKey: false })).toBe(false);
		expect(isOpenLinkGesture({ button: 1, ctrlKey: true, metaKey: false })).toBe(false);
	});
});

describe("findLinkAt", () => {
	it("finds wikilinks and markdown links under the cursor", () => {
		const line = "see [[My Note]] and [site](https://example.com)";
		expect(findLinkAt(line, 8)).toEqual({ kind: "wiki", title: "My Note" });
		expect(findLinkAt(line, 22)).toEqual({ kind: "url", href: "https://example.com" });
		expect(findLinkAt(line, 1)).toBeNull();
	});
});
