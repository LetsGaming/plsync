import { join } from "node:path";

import { STORE } from "../constants.js";
import { readJson, writeJson } from "../infra/jsonStore.js";

/**
 * @typedef {object} TokenSet
 * @property {string} accessToken
 * @property {string|null} refreshToken
 * @property {number} expiresAt  epoch ms
 * @property {string} [scope]
 */

/** Tokens land in a 0600 file inside the data dir; never in the config. */
export function createTokenStore({ dataDir, platform }) {
	const path = join(dataDir, STORE.tokenFile(platform));

	return {
		/** @returns {Promise<TokenSet|null>} */
		async read() {
			const result = await readJson(path, null);
			return result.ok ? result.value : null;
		},
		/** @param {TokenSet} tokens */
		write: (tokens) => writeJson(path, tokens),
		path,
	};
}
