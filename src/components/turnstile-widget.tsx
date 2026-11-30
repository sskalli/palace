"use client";

import Script from "next/script";
import { useCallback, useEffect, useRef } from "react";

interface TurnstileApi {
	render(
		container: HTMLElement,
		options: {
			sitekey: string;
			action?: string;
			theme?: "auto" | "light" | "dark";
			callback?: (token: string) => void;
			"expired-callback"?: () => void;
			"error-callback"?: () => void;
		},
	): string;
	remove(widgetId: string): void;
}

declare global {
	interface Window {
		turnstile?: TurnstileApi;
	}
}

export const TURNSTILE_SITE_KEY = process.env.NEXT_PUBLIC_TURNSTILE_SITE_KEY ?? "";

/**
 * Cloudflare Turnstile, rendered explicitly so it can be mounted only when needed. Tokens are single
 * use: remount the widget (change its `key`) after each submission to get a fresh one.
 */
export function TurnstileWidget({ action, onToken }: { action: string; onToken: (token: string | null) => void }) {
	const container = useRef<HTMLDivElement>(null);
	const widgetId = useRef<string | null>(null);
	const tokenHandler = useRef(onToken);
	useEffect(() => {
		tokenHandler.current = onToken;
	});

	const render = useCallback(() => {
		if (!window.turnstile || !container.current || widgetId.current) return;
		widgetId.current = window.turnstile.render(container.current, {
			sitekey: TURNSTILE_SITE_KEY,
			action,
			theme: "auto",
			callback: (token) => tokenHandler.current(token),
			"expired-callback": () => tokenHandler.current(null),
			"error-callback": () => tokenHandler.current(null),
		});
	}, [action]);

	useEffect(() => {
		render();
		return () => {
			if (widgetId.current) window.turnstile?.remove(widgetId.current);
			widgetId.current = null;
		};
	}, [render]);

	if (!TURNSTILE_SITE_KEY) return null;
	return (
		<>
			<Script src="https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit" onReady={render} />
			<div ref={container} className="auth-challenge" />
		</>
	);
}
