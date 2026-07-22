import { DIRECTION, SAFETY } from "../constants.js";

/**
 * Three-way merge between the two live playlists and the snapshot written by
 * the previous run. The snapshot is what makes "added over there" and
 * "deleted over here" distinguishable; without it a two-way sync can only ever
 * union, never propagate a removal.
 *
 * Pure: no network, no clock, no stores.
 */

/**
 * @typedef {object} Link
 * @property {string|null} spotifyId
 * @property {string|null} youtubeId
 */

/**
 * @typedef {object} SyncPlan
 * @property {import("./track.js").Track[]} addToYoutube      Spotify tracks with no live counterpart
 * @property {import("./track.js").Track[]} addToSpotify      YouTube items with no live counterpart
 * @property {import("./track.js").Track[]} removeFromYoutube live YouTube items whose Spotify side is gone
 * @property {import("./track.js").Track[]} removeFromSpotify live Spotify tracks whose YouTube side is gone
 * @property {Link[]} survivingLinks  links whose both sides are still present
 * @property {boolean} firstRun       no snapshot existed, so nothing is treated as deleted
 */

/** @param {Link[]} links @returns {{ bySpotify: Map<string, Link>, byYoutube: Map<string, Link> }} */
function indexLinks(links) {
	const bySpotify = new Map();
	const byYoutube = new Map();
	for (const link of links) {
		if (link.spotifyId) bySpotify.set(link.spotifyId, link);
		if (link.youtubeId) byYoutube.set(link.youtubeId, link);
	}
	return { bySpotify, byYoutube };
}

/**
 * @param {object} input
 * @param {Link[]} input.previousLinks   snapshot from the last successful run
 * @param {import("./track.js").Track[]} input.spotifyTracks
 * @param {import("./track.js").Track[]} input.youtubeTracks
 * @param {string} [input.direction]     one of DIRECTION
 * @param {boolean} [input.propagateDeletes]
 * @returns {SyncPlan}
 */
export function planSync({
	previousLinks,
	spotifyTracks,
	youtubeTracks,
	direction = DIRECTION.BOTH,
	propagateDeletes = true,
}) {
	const { bySpotify, byYoutube } = indexLinks(previousLinks);
	const liveSpotify = new Map(spotifyTracks.map((track) => [track.id, track]));
	const liveYoutube = new Map(youtubeTracks.map((track) => [track.id, track]));
	const firstRun = previousLinks.length === 0;

	const survivingLinks = previousLinks.filter(
		(link) =>
			(link.spotifyId ? liveSpotify.has(link.spotifyId) : false) &&
			(link.youtubeId ? liveYoutube.has(link.youtubeId) : false),
	);

	/** A track is "new" when the previous snapshot never knew about it. */
	const addToYoutube = spotifyTracks.filter((track) => {
		const link = bySpotify.get(track.id);
		return !link || !link.youtubeId || !liveYoutube.has(link.youtubeId);
	});
	const addToSpotify = youtubeTracks.filter((track) => {
		const link = byYoutube.get(track.id);
		return !link || !link.spotifyId || !liveSpotify.has(link.spotifyId);
	});

	// A removal is only real if the snapshot proves the track was there before.
	const removeFromYoutube = [];
	const removeFromSpotify = [];
	if (propagateDeletes && !firstRun) {
		for (const link of previousLinks) {
			const spotifyGone = Boolean(link.spotifyId) && !liveSpotify.has(link.spotifyId);
			const youtubeGone = Boolean(link.youtubeId) && !liveYoutube.has(link.youtubeId);
			if (spotifyGone && !youtubeGone && link.youtubeId) {
				removeFromYoutube.push(liveYoutube.get(link.youtubeId));
			}
			if (youtubeGone && !spotifyGone && link.spotifyId) {
				removeFromSpotify.push(liveSpotify.get(link.spotifyId));
			}
		}
	}

	// Anything queued for removal must not also be queued for addition.
	const removingYoutubeIds = new Set(removeFromYoutube.map((track) => track.id));
	const removingSpotifyIds = new Set(removeFromSpotify.map((track) => track.id));

	const plan = {
		addToYoutube: addToYoutube.filter((track) => !removingSpotifyIds.has(track.id)),
		addToSpotify: addToSpotify.filter((track) => !removingYoutubeIds.has(track.id)),
		removeFromYoutube,
		removeFromSpotify,
		survivingLinks,
		firstRun,
	};

	return applyDirection(plan, direction);
}

/** Drops the half of the plan a one-way pair is not allowed to write. */
function applyDirection(plan, direction) {
	if (direction === DIRECTION.TO_YOUTUBE) {
		return { ...plan, addToSpotify: [], removeFromSpotify: [] };
	}
	if (direction === DIRECTION.TO_SPOTIFY) {
		return { ...plan, addToYoutube: [], removeFromYoutube: [] };
	}
	return plan;
}

/**
 * Guard against a truncated read wiping the other side: a run may only delete a
 * small fraction of what the snapshot knew about, unless explicitly forced.
 *
 * @param {SyncPlan} plan
 * @param {number} previousLinkCount
 * @param {{ maxDeleteRatio?: number, minDeletesAllowed?: number }} [limits]
 * @returns {{ allowed: boolean, requested: number, ceiling: number }}
 */
export function checkDeleteSafety(plan, previousLinkCount, limits = {}) {
	const ratio = limits.maxDeleteRatio ?? SAFETY.MAX_DELETE_RATIO;
	const floor = limits.minDeletesAllowed ?? SAFETY.MIN_DELETES_ALLOWED;
	const requested = plan.removeFromYoutube.length + plan.removeFromSpotify.length;
	const ceiling = Math.max(floor, Math.ceil(previousLinkCount * ratio));
	return { allowed: requested <= ceiling, requested, ceiling };
}
