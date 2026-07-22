import { PLATFORM, RESOLVER, YOUTUBE } from "../../constants.js";
import { ok } from "../../core/result.js";
import { buildSearchQuery, createTrack, parseIsoDurationMs } from "../../core/track.js";

/**
 * Official search.list resolver: 100 units and one of only 100 daily search
 * calls per project. Correct and supported, but far too scarce to be the
 * primary path, so it sits behind the YouTube Music resolver in the chain.
 *
 * @implements {import("../playlistPort.js").ResolverPort}
 */

/** @param {{ youtube: ReturnType<import("../youtubePlaylist.js").createYoutubePlaylistAdapter> }} deps */
export function createYoutubeDataResolver({ youtube, logger }) {
	async function findCandidates(track) {
		const url =
			`${YOUTUBE.API_BASE}/search?part=snippet&type=video` +
			`&videoCategoryId=${YOUTUBE.MUSIC_CATEGORY_ID}` +
			`&maxResults=${YOUTUBE.SEARCH_LIMIT}&q=${encodeURIComponent(buildSearchQuery(track))}`;

		const response = await youtube.metered(YOUTUBE.QUOTA.COST.SEARCH, url, {}, { search: true });
		if (!response.ok) return response;

		const candidates = (response.value.items ?? [])
			.filter((item) => item.id?.videoId)
			.map((item) =>
				createTrack({
					platform: PLATFORM.YOUTUBE,
					id: item.id.videoId,
					title: item.snippet?.title ?? "",
					artists: [item.snippet?.channelTitle].filter(Boolean),
					durationMs: null,
				}),
			);

		return attachDurations(candidates);
	}

	/** search.list omits duration; one extra unit buys it for the whole result set. */
	async function attachDurations(candidates) {
		if (candidates.length === 0) return ok(candidates);
		const ids = candidates.map((candidate) => candidate.id).join(",");
		const response = await youtube.metered(
			YOUTUBE.QUOTA.COST.LIST,
			`${YOUTUBE.API_BASE}/videos?part=contentDetails&id=${ids}`,
		);
		if (!response.ok) {
			logger.debug("candidate duration lookup skipped", { reason: response.error.code });
			return ok(candidates);
		}
		const byId = new Map(candidates.map((candidate) => [candidate.id, candidate]));
		for (const video of response.value.items ?? []) {
			const candidate = byId.get(video.id);
			if (candidate) candidate.durationMs = parseIsoDurationMs(video.contentDetails?.duration);
		}
		return ok([...byId.values()]);
	}

	return { name: RESOLVER.YTDATA, findCandidates };
}
