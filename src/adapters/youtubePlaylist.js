import { ERROR_CODE, PLATFORM, YOUTUBE } from "../constants.js";
import { fail, ok } from "../core/result.js";
import { createTrack, parseIsoDurationMs } from "../core/track.js";
import { emptyWriteReport } from "./playlistPort.js";

/**
 * YouTube Data API v3 adapter.
 *
 * Playlists are shared between YouTube and YouTube Music, so writing here shows
 * up in the YTM app. Two constraints shape this file:
 *   - every call is metered against the daily quota before it is made;
 *   - inserts and deletes cost 50 units each and cannot be batched, so a run
 *     stops cleanly when the budget runs out and resumes on the next run.
 *
 * @implements {import("./playlistPort.js").PlaylistPort}
 */

/** @param {string} title @returns {boolean} */
const isUnavailable = (title) => YOUTUBE.UNAVAILABLE_TITLES.includes(title.trim().toLowerCase());

/** "Daft Punk - Topic" is the uploader for official art tracks; strip the suffix. */
function channelToArtist(channelTitle) {
	if (!channelTitle) return [];
	const cleaned = channelTitle.replace(new RegExp(`${YOUTUBE.TOPIC_CHANNEL_SUFFIX}$`, "i"), "").trim();
	return cleaned ? [cleaned] : [];
}

/** Raw playlistItem -> domain track. Pure. */
function toTrack(item) {
	const videoId = item?.contentDetails?.videoId;
	const snippet = item?.snippet;
	if (!videoId || !snippet || isUnavailable(snippet.title ?? "")) return null;
	return createTrack({
		platform: PLATFORM.YOUTUBE,
		id: videoId,
		itemId: item.id,
		title: snippet.title,
		artists: channelToArtist(snippet.videoOwnerChannelTitle),
		durationMs: null,
	});
}

function chunk(items, size) {
	const out = [];
	for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
	return out;
}

/**
 * @param {{ client: { request: Function }, quota: import("../infra/quotaLedger.js").QuotaLedger,
 *           logger: import("../infra/logger.js").Logger }} deps
 */
export function createYoutubePlaylistAdapter({ client, quota, logger }) {
	/** Every request goes through here so nothing can bypass the meter. */
	async function metered(cost, url, options = {}, { search = false } = {}) {
		const reserved = await quota.reserve(cost, { search });
		if (!reserved.ok) return reserved;

		const response = await client.request(url, options);
		// A refused call did not consume upstream quota, so give the budget back.
		if (!response.ok && response.error.code === ERROR_CODE.RATE_LIMIT) {
			await quota.refund(cost, { search });
		}
		return response;
	}

	async function listTracks(playlistId) {
		const tracks = [];
		let pageToken = "";

		do {
			const url =
				`${YOUTUBE.API_BASE}/playlistItems?part=snippet,contentDetails` +
				`&maxResults=${YOUTUBE.PAGE_SIZE}&playlistId=${encodeURIComponent(playlistId)}` +
				(pageToken ? `&pageToken=${encodeURIComponent(pageToken)}` : "");

			const page = await metered(YOUTUBE.QUOTA.COST.LIST, url);
			if (!page.ok) return page;

			for (const item of page.value.items ?? []) {
				const track = toTrack(item);
				if (track) tracks.push(track);
			}
			pageToken = page.value.nextPageToken ?? "";
		} while (pageToken);

		const enriched = await attachDurations(tracks);
		logger.debug("youtube playlist read", { playlistId, count: enriched.length });
		return ok(enriched);
	}

	/**
	 * videos.list costs 1 unit for up to 50 ids, which is cheap enough to always
	 * do: duration is the strongest signal for rejecting a wrong match.
	 */
	async function attachDurations(tracks) {
		const byId = new Map(tracks.map((track) => [track.id, track]));
		for (const batch of chunk([...byId.keys()], YOUTUBE.VIDEO_LOOKUP_CHUNK_SIZE)) {
			const url = `${YOUTUBE.API_BASE}/videos?part=contentDetails&id=${batch.join(",")}`;
			const response = await metered(YOUTUBE.QUOTA.COST.LIST, url);
			if (!response.ok) {
				logger.warn("duration lookup skipped", { reason: response.error.code });
				break;
			}
			for (const video of response.value.items ?? []) {
				const track = byId.get(video.id);
				if (track) track.durationMs = parseIsoDurationMs(video.contentDetails?.duration);
			}
		}
		return [...byId.values()];
	}

	async function addTracks(playlistId, tracks) {
		const report = emptyWriteReport();
		for (const track of tracks) {
			const response = await metered(YOUTUBE.QUOTA.COST.INSERT, `${YOUTUBE.API_BASE}/playlistItems?part=snippet`, {
				method: "POST",
				json: {
					snippet: {
						playlistId,
						resourceId: { kind: "youtube#video", videoId: track.id },
					},
				},
			});

			if (response.ok) {
				report.applied.push(track);
				continue;
			}
			report.failed.push({ track, error: response.error });
			if (response.error.code === ERROR_CODE.QUOTA) {
				report.stopped = true;
				break;
			}
		}
		return ok(report);
	}

	async function removeTracks(playlistId, tracks) {
		const report = emptyWriteReport();
		for (const track of tracks) {
			if (!track.itemId) {
				report.failed.push({
					track,
					error: { code: ERROR_CODE.UNSUPPORTED, message: "Missing playlistItem id; re-read the playlist" },
				});
				continue;
			}
			const response = await metered(
				YOUTUBE.QUOTA.COST.DELETE,
				`${YOUTUBE.API_BASE}/playlistItems?id=${encodeURIComponent(track.itemId)}`,
				{ method: "DELETE" },
			);

			if (response.ok) {
				report.applied.push(track);
				continue;
			}
			report.failed.push({ track, error: response.error });
			if (response.error.code === ERROR_CODE.QUOTA) {
				report.stopped = true;
				break;
			}
		}
		return ok(report);
	}

	/** Confirms which playlist is being written to. Costs one unit. */
	async function describePlaylist(playlistId) {
		const response = await metered(
			YOUTUBE.QUOTA.COST.LIST,
			`${YOUTUBE.API_BASE}/playlists?part=snippet&id=${encodeURIComponent(playlistId)}`,
		);
		if (!response.ok) return response;
		const found = response.value.items?.[0];
		if (!found) return fail(ERROR_CODE.NOT_FOUND, `YouTube playlist ${playlistId} not found or not yours`);
		return ok({ id: found.id, name: found.snippet?.title ?? "" });
	}

	return {
		platform: PLATFORM.YOUTUBE,
		listTracks,
		addTracks,
		removeTracks,
		describePlaylist,
		metered,
	};
}

export const __testing = { toTrack, channelToArtist };
