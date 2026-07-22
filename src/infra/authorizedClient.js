import { ERROR_CODE } from "../constants.js";

/**
 * Wraps the shared HTTP client with bearer auth and a single silent retry when
 * the upstream rejects the token mid-run.
 *
 * @param {{ http: import("./httpClient.js").HttpClient, auth: { getAccessToken: Function, invalidate: Function } }} deps
 */
export function createAuthorizedClient({ http, auth }) {
	async function request(url, options = {}) {
		const token = await auth.getAccessToken();
		if (!token.ok) return token;

		const send = (bearer) =>
			http.request(url, { ...options, headers: { ...options.headers, authorization: `Bearer ${bearer}` } });

		const first = await send(token.value);
		if (first.ok || first.error.code !== ERROR_CODE.AUTH) return first;

		await auth.invalidate();
		const retried = await auth.getAccessToken();
		if (!retried.ok) return retried;
		return send(retried.value);
	}

	return { request };
}
