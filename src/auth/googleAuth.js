import { randomBytes } from "node:crypto";

import { ERROR_CODE, YOUTUBE } from "../constants.js";
import { fail, ok } from "../core/result.js";
import { awaitRedirect, openBrowser } from "./loopback.js";

/**
 * Installed-app OAuth for the YouTube Data API. Create the credential as
 * "Desktop app"; its client secret is not confidential by design.
 *
 * Consent screens left in "Testing" hand out refresh tokens that die after
 * seven days. Publish the app (the unverified-app warning is expected for
 * personal use) if you do not want to re-authorise every week.
 */

const STATE_BYTES = 16;

/**
 * @param {{ clientId: string, clientSecret: string, redirectUri: string,
 *           tokenStore: import("./tokenStore.js").TokenStore,
 *           http: import("../infra/httpClient.js").HttpClient,
 *           logger: import("../infra/logger.js").Logger }} deps
 */
export function createGoogleAuth({ clientId, clientSecret, redirectUri, tokenStore, http, logger }) {
	function toTokenSet(payload, previousRefresh) {
		return {
			accessToken: payload.access_token,
			refreshToken: payload.refresh_token ?? previousRefresh,
			expiresAt: Date.now() + payload.expires_in * 1000,
			scope: payload.scope,
		};
	}

	async function login() {
		const state = randomBytes(STATE_BYTES).toString("base64url");
		const authorizeUrl = new URL(YOUTUBE.AUTHORIZE_URL);
		authorizeUrl.search = new URLSearchParams({
			client_id: clientId,
			response_type: "code",
			redirect_uri: redirectUri,
			scope: YOUTUBE.SCOPES.join(" "),
			// offline + consent is what actually returns a refresh token.
			access_type: "offline",
			prompt: "consent",
			state,
		}).toString();

		logger.print(`\nOpen this URL to authorise YouTube (copy the WHOLE line, it contains "&"):`);
		logger.print(`${authorizeUrl}\n`);
		openBrowser(authorizeUrl.toString());

		const redirect = await awaitRedirect({ redirectUri });
		if (!redirect.ok) return redirect;

		const params = redirect.value;
		if (params.get("state") !== state) return fail(ERROR_CODE.AUTH, "OAuth state mismatch; aborting");
		if (params.has("error")) {
			return fail(ERROR_CODE.AUTH, explainAuthError(params.get("error")));
		}

		const exchange = await http.request(YOUTUBE.TOKEN_URL, {
			method: "POST",
			form: new URLSearchParams({
				grant_type: "authorization_code",
				code: params.get("code") ?? "",
				redirect_uri: redirectUri,
				client_id: clientId,
				client_secret: clientSecret,
			}),
		});
		if (!exchange.ok) return exchange;

		const tokens = toTokenSet(exchange.value, null);
		await tokenStore.write(tokens);
		return ok(tokens);
	}

	async function refresh(tokens) {
		if (!tokens.refreshToken) {
			return fail(ERROR_CODE.AUTH, "No Google refresh token stored; run `login youtube`");
		}
		const response = await http.request(YOUTUBE.TOKEN_URL, {
			method: "POST",
			form: new URLSearchParams({
				grant_type: "refresh_token",
				refresh_token: tokens.refreshToken,
				client_id: clientId,
				client_secret: clientSecret,
			}),
		});
		if (!response.ok) {
			return fail(
				ERROR_CODE.AUTH,
				"Google refresh failed. Consent screens in Testing expire refresh tokens after 7 days; re-run `login youtube`.",
				response.error,
			);
		}
		const next = toTokenSet(response.value, tokens.refreshToken);
		await tokenStore.write(next);
		return ok(next);
	}

	/** @returns {Promise<import("../core/result.js").Result<string>>} */
	async function getAccessToken() {
		const stored = await tokenStore.read();
		if (!stored) return fail(ERROR_CODE.AUTH, "YouTube not authorised; run `login youtube`");
		if (stored.expiresAt - YOUTUBE.TOKEN_REFRESH_MARGIN_MS > Date.now()) return ok(stored.accessToken);

		const refreshed = await refresh(stored);
		return refreshed.ok ? ok(refreshed.value.accessToken) : refreshed;
	}

	/** Forces the next getAccessToken() to refresh, used after an upstream 401. */
	async function invalidate() {
		const stored = await tokenStore.read();
		if (stored) await tokenStore.write({ ...stored, expiresAt: 0 });
	}

	return { login, getAccessToken, invalidate };
}

/**
 * Google's OAuth errors are terse and the two common ones have very different
 * fixes, so the console link and the actual remedy are surfaced here rather
 * than leaving the user to search for "access_denied".
 *
 * @param {string|null} code
 * @returns {string}
 */
export function explainAuthError(code) {
	if (code === "access_denied") {
		return (
			"Google refused: access_denied. An External app in Testing only admits accounts on its " +
			"tester list. Open https://console.cloud.google.com/auth/audience and either click " +
			'"Publish app" (recommended: no weekly expiry), or add your account under "Test users" ' +
			"(note: test-user consent, refresh token included, expires after 7 days)."
		);
	}
	if (code === "invalid_request") {
		return (
			"Google refused: invalid_request. Usually a truncated authorization URL - make sure the " +
			"whole line was opened, including everything after the first '&'."
		);
	}
	return `Google denied authorisation: ${code}`;
}
