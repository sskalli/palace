import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { checkFormToken, FORM_MAX_AGE_MS, FORM_MIN_AGE_MS, issueFormToken } from "./form-token";

beforeEach(() => vi.stubEnv("AUTH_SECRET", "test-secret"));
afterEach(() => vi.unstubAllEnvs());

const issued = Date.UTC(2026, 10, 28, 12);

it("accepts a token once the minimum fill time has passed", () => {
	const token = issueFormToken("register", issued);
	expect(checkFormToken(token, "register", issued + FORM_MIN_AGE_MS)).toBe("ok");
});

it("rejects forms submitted faster than a person could fill them in", () => {
	expect(checkFormToken(issueFormToken("register", issued), "register", issued + 500)).toBe("too_fast");
});

it("rejects expired tokens", () => {
	expect(checkFormToken(issueFormToken("register", issued), "register", issued + FORM_MAX_AGE_MS + 1)).toBe(
		"expired",
	);
});

it("rejects tampered timestamps, other purposes, other secrets and junk", () => {
	const token = issueFormToken("register", issued);
	const [, mac] = token.split(".");
	expect(checkFormToken(`${issued - 60_000}.${mac}`, "register", issued + 10_000)).toBe("invalid");
	expect(checkFormToken(token, "other", issued + 10_000)).toBe("invalid");
	vi.stubEnv("AUTH_SECRET", "another-secret");
	expect(checkFormToken(token, "register", issued + 10_000)).toBe("invalid");
	expect(checkFormToken("", "register")).toBe("invalid");
	expect(checkFormToken(undefined, "register")).toBe("invalid");
	expect(checkFormToken("1.abc", "register")).toBe("invalid");
});
