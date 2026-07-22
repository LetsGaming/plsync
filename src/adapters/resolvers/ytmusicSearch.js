import { ERROR_CODE, PLATFORM, RESOLVER } from "../../constants.js";
import { fail, ok } from "../../core/result.js";
import { buildSearchQuery, createTrack } from "../../core/track.js";

/**
 * Search against YouTube Music's own web endpoint via `ytmusic-api`.
 *
 * Why this exists: the official search.list is capped at 100 calls per day per
 * project, which makes the first sync of any real playlist take a week. This
 * path is read-only, unauthenticated, and unmetered, and it returns proper song
 * results (artist + album + duration) rather than generic video hits, so the
 * matcher has far more to work with. Writes still go through the official API.
 *
 * Unofficial means it can break without notice, hence the resolver chain.
 *
 * @implements {import("../playlistPort.js").ResolverPort}
 */

const SECONDS_PER_DAY = 86_400;
const MS_PER_SECOND = 1000;

/** The library reports seconds; guard in case a future version switches to ms. */
function toDurationMs(duration) {
	if (typeof duration !== "number" || !Number.isFinite(duration)) return null;
	return duration > SECONDS_PER_DAY ? duration : duration * MS_PER_SECOND;
}

/** SongDetailed -> domain track. Pure. */
function toTrack(song) {
	if (!song?.videoId) return null;
	const artists = [song.artist?.name, ...(song.artists ?? []).map((entry) => entry?.name)].filter(Boolean);
	return createTrack({
		platform: PLATFORM.YOUTUBE,
		id: song.videoId,
		title: song.name ?? "",
		artists: [...new Set(artists)],
		durationMs: toDurationMs(song.duration),
		album: song.album?.name ?? null,
	});
}

/**
 * @param {{ logger: import("../../infra/logger.js").Logger, searchLimit?: number }} deps
 */
export function createYtMusicResolver({ logger, searchLimit = 10 }) {
	/** @type {Promise<object|null>|null} */
	let clientPromise = null;

	/** Loaded lazily so a missing or broken optional dependency degrades instead of crashing. */
	async function getClient() {
		if (!clientPromise) {
			clientPromise = (async () => {
				try {
					const { default: YTMusic } = await import("ytmusic-api");
					const client = new YTMusic();
					await client.initialize();
					return client;
				} catch (cause) {
					logger.warn("ytmusic-api unavailable, falling back", { reason: String(cause) });
					return null;
				}
			})();
		}
		return clientPromise;
	}

	async function findCandidates(track) {
		const client = await getClient();
		if (!client) return fail(ERROR_CODE.UNSUPPORTED, "ytmusic-api could not be initialised");

		try {
			const songs = await client.searchSongs(buildSearchQuery(track));
			return ok(songs.slice(0, searchLimit).map(toTrack).filter(Boolean));
		} catch (cause) {
			return fail(ERROR_CODE.NETWORK, "YouTube Music search failed", String(cause));
		}
	}

	return { name: RESOLVER.YTMUSIC, findCandidates };
}

export const __testing = { toTrack, toDurationMs };
