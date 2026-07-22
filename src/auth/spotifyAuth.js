import { createHash, randomBytes } from "node:crypto";

import { ERROR_CODE, SPOTIFY } from "../constants.js";
import { fail, ok } from "../core/result.js";
import { awaitRedirect, openBrowser } from "./loopback.js";

/**
 * Authorization Code + PKCE. No client secret, which is what lets this run as a
 * local script. Playlist scopes work on free accounts; only playback scopes
 * would require Premium, and none are requested here.
 */

const base64Url = (buffer) => buffer.toString("base64url");
const VERIFIER_BYTES = 32;
const STATE_BYTES = 16;

/**
 * @param {{ clientId: string, redirectUri: string, tokenStore: import("./tokenStore.js").TokenStore,
 *           http: import("../infra/httpClient.js").HttpClient, logger: import("../infra/logger.js").Logger }} deps
 */
export function createSpotifyAuth({ clientId, redirectUri, tokenStore, http, logger }) {
	/** @param {unknown} payload @param {string|null} previousRefresh */
	function toTokenSet(payload, previousRefresh) {
		return {
			accessToken: payload.access_token,
			// PKCE rotates the refresh token; keep the old one if none came back.
			refreshToken: payload.refresh_token ?? previousRefresh,
			expiresAt: Date.now() + payload.expires_in * 1000,
			scope: payload.scope,
		};
	}

	async function login() {
		const verifier = base64Url(randomBytes(VERIFIER_BYTES));
		const challenge = base64Url(createHash("sha256").update(verifier).digest());
		const state = base64Url(randomBytes(STATE_BYTES));

		const authorizeUrl = new URL(SPOTIFY.AUTHORIZE_URL);
		authorizeUrl.search = new URLSearchParams({
			client_id: clientId,
			response_type: "code",
			redirect_uri: redirectUri,
			code_challenge_method: "S256",
			code_challenge: challenge,
			state,
			scope: SPOTIFY.SCOPES.join(" "),
		}).toString();

		logger.print(`\nOpen this URL to authorise Spotify (copy the WHOLE line, it contains "&"):`);
		logger.print(`${authorizeUrl}\n`);
		openBrowser(authorizeUrl.toString());

		const redirect = await awaitRedirect({ redirectUri });
		if (!redirect.ok) return redirect;

		const params = redirect.value;
		if (params.get("state") !== state) {
			return fail(ERROR_CODE.AUTH, "OAuth state mismatch; aborting");
		}
		if (params.has("error")) {
			return fail(ERROR_CODE.AUTH, `Spotify denied authorisation: ${params.get("error")}`);
		}

		const exchange = await http.request(SPOTIFY.TOKEN_URL, {
			method: "POST",
			form: new URLSearchParams({
				grant_type: "authorization_code",
				code: params.get("code") ?? "",
				redirect_uri: redirectUri,
				client_id: clientId,
				code_verifier: verifier,
			}),
		});
		if (!exchange.ok) return exchange;

		const tokens = toTokenSet(exchange.value, null);
		await tokenStore.write(tokens);
		return ok(tokens);
	}

	async function refresh(tokens) {
		if (!tokens.refreshToken) {
			return fail(ERROR_CODE.AUTH, "No Spotify refresh token stored; run `login spotify`");
		}
		const response = await http.request(SPOTIFY.TOKEN_URL, {
			method: "POST",
			form: new URLSearchParams({
				grant_type: "refresh_token",
				refresh_token: tokens.refreshToken,
				client_id: clientId,
			}),
		});
		if (!response.ok) return response;

		const next = toTokenSet(response.value, tokens.refreshToken);
		await tokenStore.write(next);
		return ok(next);
	}

	/** @returns {Promise<import("../core/result.js").Result<string>>} */
	async function getAccessToken() {
		const stored = await tokenStore.read();
		if (!stored) return fail(ERROR_CODE.AUTH, "Spotify not authorised; run `login spotify`");
		if (stored.expiresAt - SPOTIFY.TOKEN_REFRESH_MARGIN_MS > Date.now()) return ok(stored.accessToken);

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
