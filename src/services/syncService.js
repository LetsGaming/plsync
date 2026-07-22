import { DIRECTION, ERROR_CODE, PLATFORM } from "../constants.js";
import { rankCandidates } from "../core/match.js";
import { checkDeleteSafety, planSync } from "../core/plan.js";
import { describeError, fail, ok } from "../core/result.js";
import { describeTrack } from "../core/track.js";

/**
 * Orchestrates one sync run for one pair: read both sides, diff against the
 * snapshot, resolve the additions to ids on the other platform, write, and
 * persist what actually succeeded.
 *
 * The invariant that keeps repeated runs correct: a link is only recorded after
 * the corresponding write came back successful. Anything that failed stays
 * "new" and is retried next run.
 */

/** @typedef {{ spotifyId: string|null, youtubeId: string|null }} Link */

/**
 * @param {object} deps
 * @param {import("../adapters/playlistPort.js").PlaylistPort & { findCandidates: Function }} deps.spotify
 * @param {import("../adapters/playlistPort.js").PlaylistPort} deps.youtube
 * @param {import("../adapters/playlistPort.js").ResolverPort} deps.resolver
 * @param {ReturnType<import("../stores/linkStore.js").createLinkStore>} deps.linkStore
 * @param {ReturnType<import("../stores/syncStateStore.js").createSyncStateStore>} deps.stateStore
 * @param {import("../infra/logger.js").Logger} deps.logger
 * @param {{ minScore?: number, durationToleranceMs?: number }} [deps.matching]
 * @param {{ maxDeleteRatio?: number, minDeletesAllowed?: number }} [deps.safety]
 */
export function createSyncService({ spotify, youtube, resolver, linkStore, stateStore, logger, matching = {}, safety = {} }) {
	/**
	 * Finds the best counterpart for a track, preferring the cache over a search.
	 * @returns {Promise<{ track: import("../core/track.js").Track, score: number }|null>}
	 */
	async function resolveCounterpart(source, port, targetPlatform) {
		if (linkStore.isUnresolvable(source.platform, source.id)) return null;

		const candidates = await port.findCandidates(source);
		if (!candidates.ok) {
			logger.warn("search failed", { track: describeTrack(source), error: describeError(candidates.error) });
			return null;
		}

		const [best] = rankCandidates(source, candidates.value, matching);
		if (!best) {
			logger.info("no confident match", { platform: targetPlatform, track: describeTrack(source) });
			linkStore.rememberUnresolvable(source.platform, source.id, "no candidate above threshold");
			return null;
		}
		return best;
	}

	/**
	 * @param {{ name: string, spotifyPlaylistId: string, youtubePlaylistId: string, direction?: string,
	 *           propagateDeletes?: boolean }} pair
	 * @param {{ dryRun?: boolean, force?: boolean }} [options]
	 */
	/**
	 * Best-effort naming. A wrong playlist id is otherwise invisible until the
	 * tracks land somewhere they should not.
	 */
	async function describe(port, playlistId) {
		if (typeof port.describePlaylist !== "function") return null;
		const described = await port.describePlaylist(playlistId);
		if (!described.ok) {
			logger.debug("could not name playlist", { playlistId, error: describeError(described.error) });
			return null;
		}
		return described.value.name || null;
	}

	async function run(pair, { dryRun = false, force = false } = {}) {
		const sourceName = await describe(spotify, pair.spotifyPlaylistId);
		const targetName = await describe(youtube, pair.youtubePlaylistId);

		const spotifyTracks = await spotify.listTracks(pair.spotifyPlaylistId);
		if (!spotifyTracks.ok) return spotifyTracks;
		const youtubeTracks = await youtube.listTracks(pair.youtubePlaylistId);
		if (!youtubeTracks.ok) return youtubeTracks;

		const previous = stateStore.getPair(pair.name);
		const plan = planSync({
			previousLinks: previous.links,
			spotifyTracks: spotifyTracks.value,
			youtubeTracks: youtubeTracks.value,
			direction: pair.direction ?? DIRECTION.BOTH,
			propagateDeletes: pair.propagateDeletes !== false,
		});

		const guard = checkDeleteSafety(plan, previous.links.length, safety);
		if (!guard.allowed && !force) {
			return fail(
				ERROR_CODE.SAFETY,
				`Refusing to delete ${guard.requested} tracks (ceiling ${guard.ceiling}). ` +
					"Re-run with --force if this is intentional.",
			);
		}

		const liveYoutubeIds = new Set(youtubeTracks.value.map((track) => track.id));
		const liveSpotifyIds = new Set(spotifyTracks.value.map((track) => track.id));
		const newLinks = [];
		const linkedYoutubeIds = new Set();

		// --- Spotify -> YouTube -------------------------------------------------
		/** @type {Map<string, string>} videoId -> spotifyId, for links after a successful insert */
		const pendingYoutubeInserts = new Map();
		const youtubeInsertTracks = [];

		for (const track of plan.addToYoutube) {
			const cached = linkStore.getYoutubeId(track.id);
			const resolved = cached ? { track: { ...track, platform: PLATFORM.YOUTUBE, id: cached, itemId: null }, score: null } : await resolveCounterpart(track, resolver, PLATFORM.YOUTUBE);
			if (!resolved) continue;

			const videoId = resolved.track.id;
			linkStore.remember({ spotifyId: track.id, youtubeId: videoId, score: resolved.score });

			if (liveYoutubeIds.has(videoId) || linkedYoutubeIds.has(videoId)) {
				// Already over there: this is a first-run seed or a duplicate, not a write.
				newLinks.push({ spotifyId: track.id, youtubeId: videoId });
				linkedYoutubeIds.add(videoId);
				continue;
			}
			pendingYoutubeInserts.set(videoId, track.id);
			youtubeInsertTracks.push(resolved.track);
			linkedYoutubeIds.add(videoId);
		}

		// --- YouTube -> Spotify -------------------------------------------------
		/** @type {Map<string, string>} spotifyId -> youtubeId */
		const pendingSpotifyAdds = new Map();
		const spotifyAddTracks = [];

		for (const track of plan.addToSpotify) {
			if (linkedYoutubeIds.has(track.id)) continue; // already handled from the Spotify side

			const cached = linkStore.getSpotifyId(track.id);
			const resolved = cached
				? { track: { ...track, platform: PLATFORM.SPOTIFY, id: cached, itemId: null }, score: null }
				: await resolveCounterpart(track, spotify, PLATFORM.SPOTIFY);
			if (!resolved) continue;

			const spotifyId = resolved.track.id;
			linkStore.remember({ spotifyId, youtubeId: track.id, score: resolved.score });

			if (liveSpotifyIds.has(spotifyId) || pendingSpotifyAdds.has(spotifyId)) {
				newLinks.push({ spotifyId, youtubeId: track.id });
				continue;
			}
			pendingSpotifyAdds.set(spotifyId, track.id);
			spotifyAddTracks.push(resolved.track);
		}

		const summary = {
			pair: pair.name,
			dryRun,
			source: { id: pair.spotifyPlaylistId, name: sourceName },
			target: { id: pair.youtubePlaylistId, name: targetName },
			read: { spotify: spotifyTracks.value.length, youtube: youtubeTracks.value.length },
			planned: {
				addToYoutube: youtubeInsertTracks.length,
				addToSpotify: spotifyAddTracks.length,
				removeFromYoutube: plan.removeFromYoutube.length,
				removeFromSpotify: plan.removeFromSpotify.length,
				seeded: newLinks.length,
			},
			applied: { addToYoutube: 0, addToSpotify: 0, removeFromYoutube: 0, removeFromSpotify: 0 },
			failures: [],
			partial: false,
		};

		if (dryRun) {
			// Resolutions are facts about the catalogues, not sync state, so the
			// cache is kept; the snapshot deliberately is not written.
			await linkStore.save();
			return ok({ ...summary, plan: describePlan(plan, youtubeInsertTracks, spotifyAddTracks) });
		}

		// --- apply --------------------------------------------------------------
		const removedYoutubeIds = new Set();
		const removedSpotifyIds = new Set();

		if (youtubeInsertTracks.length > 0) {
			const report = await youtube.addTracks(pair.youtubePlaylistId, youtubeInsertTracks);
			if (!report.ok) return report;
			for (const track of report.value.applied) {
				newLinks.push({ spotifyId: pendingYoutubeInserts.get(track.id) ?? null, youtubeId: track.id });
			}
			summary.applied.addToYoutube = report.value.applied.length;
			summary.partial ||= report.value.stopped;
			collectFailures(summary, report.value, "addToYoutube");
			// A video that cannot be inserted should not poison the cache forever.
			for (const { track } of report.value.failed) {
				const spotifyId = pendingYoutubeInserts.get(track.id);
				if (spotifyId) linkStore.forget(spotifyId);
			}
		}

		if (spotifyAddTracks.length > 0) {
			const report = await spotify.addTracks(pair.spotifyPlaylistId, spotifyAddTracks);
			if (!report.ok) return report;
			for (const track of report.value.applied) {
				newLinks.push({ spotifyId: track.id, youtubeId: pendingSpotifyAdds.get(track.id) ?? null });
			}
			summary.applied.addToSpotify = report.value.applied.length;
			collectFailures(summary, report.value, "addToSpotify");
		}

		if (plan.removeFromYoutube.length > 0 && !summary.partial) {
			const report = await youtube.removeTracks(pair.youtubePlaylistId, plan.removeFromYoutube);
			if (!report.ok) return report;
			for (const track of report.value.applied) removedYoutubeIds.add(track.id);
			summary.applied.removeFromYoutube = report.value.applied.length;
			summary.partial ||= report.value.stopped;
			collectFailures(summary, report.value, "removeFromYoutube");
		}

		if (plan.removeFromSpotify.length > 0) {
			const report = await spotify.removeTracks(pair.spotifyPlaylistId, plan.removeFromSpotify);
			if (!report.ok) return report;
			for (const track of report.value.applied) removedSpotifyIds.add(track.id);
			summary.applied.removeFromSpotify = report.value.applied.length;
			collectFailures(summary, report.value, "removeFromSpotify");
		}

		const finalLinks = mergeLinks(plan.survivingLinks, newLinks, removedSpotifyIds, removedYoutubeIds);
		stateStore.setPair(pair.name, finalLinks);
		await stateStore.save();
		await linkStore.save();

		return ok(summary);
	}

	return { run };
}

function collectFailures(summary, report, stage) {
	for (const { track, error } of report.failed) {
		summary.failures.push({ stage, track: describeTrack(track), error: describeError(error) });
	}
}

/**
 * Survivors first, then this run's links, minus anything that was just deleted.
 * Deduped on both ids so a re-resolved track cannot appear twice.
 */
function mergeLinks(survivingLinks, newLinks, removedSpotifyIds, removedYoutubeIds) {
	const seenSpotify = new Set();
	const seenYoutube = new Set();
	const out = [];

	for (const link of [...survivingLinks, ...newLinks]) {
		if (link.spotifyId && removedSpotifyIds.has(link.spotifyId)) continue;
		if (link.youtubeId && removedYoutubeIds.has(link.youtubeId)) continue;
		if (link.spotifyId && seenSpotify.has(link.spotifyId)) continue;
		if (link.youtubeId && seenYoutube.has(link.youtubeId)) continue;
		if (link.spotifyId) seenSpotify.add(link.spotifyId);
		if (link.youtubeId) seenYoutube.add(link.youtubeId);
		out.push(link);
	}
	return out;
}

/** Human-readable preview used by --dry-run. */
function describePlan(plan, youtubeInsertTracks, spotifyAddTracks) {
	return {
		addToYoutube: youtubeInsertTracks.map(describeTrack),
		addToSpotify: spotifyAddTracks.map(describeTrack),
		removeFromYoutube: plan.removeFromYoutube.map(describeTrack),
		removeFromSpotify: plan.removeFromSpotify.map(describeTrack),
	};
}
