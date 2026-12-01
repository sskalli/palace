import { expect, it } from "vitest";
import { passwordPolicyError } from "./password-policy";

it("accepts a reasonable password", () => {
	expect(passwordPolicyError("correct horse battery", "ada@example.org")).toBeNull();
});

it.each([
	["shortpw", "at least 10"],
	["password123", "too common"],
	["aaaaaaaaaaaa", "varied"],
	["é".repeat(37), "at most 72 bytes"],
	["ada.lovelace!2026", "email"],
])("rejects %s", (password, reason) => {
	expect(passwordPolicyError(password, "ada.lovelace@example.org")).toContain(reason);
});
