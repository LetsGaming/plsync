import { RESOLVER } from "../../constants.js";
import { ok } from "../../core/result.js";
import { createYoutubeDataResolver } from "./youtubeDataSearch.js";
import { createYtMusicResolver } from "./ytmusicSearch.js";

/**
 * One registry decides which resolvers exist and in what order they are tried.
 * Adding a backend means adding a factory here, not touching the sync service.
 */
const FACTORIES = Object.freeze({
	[RESOLVER.YTMUSIC]: createYtMusicResolver,
	[RESOLVER.YTDATA]: createYoutubeDataResolver,
});

/**
 * Builds a resolver that walks the configured chain and returns the first
 * usable answer. A dead unofficial endpoint degrades to the official one
 * instead of failing the run.
 *
 * @param {{ order: string[], deps: object, logger: import("../../infra/logger.js").Logger }} input
 * @returns {import("../playlistPort.js").ResolverPort}
 */
export function createResolverChain({ order, deps, logger }) {
	const members = order
		.filter((name) => {
			if (FACTORIES[name]) return true;
			logger.warn("unknown resolver ignored", { name });
			return false;
		})
		.map((name) => FACTORIES[name]({ ...deps, logger }));

	async function findCandidates(track) {
		let lastError = null;
		for (const member of members) {
			const result = await member.findCandidates(track);
			if (result.ok && result.value.length > 0) return result;
			if (!result.ok) {
				lastError = result;
				logger.debug("resolver failed, trying next", { resolver: member.name, code: result.error.code });
			}
		}
		// Every resolver answered but nobody knew the song: that is a clean empty result.
		return lastError && members.length === 1 ? lastError : ok([]);
	}

	return { name: members.map((member) => member.name).join(">"), findCandidates };
}
