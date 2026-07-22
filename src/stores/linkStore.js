import { join } from "node:path";

import { PLATFORM, SAFETY, STORE } from "../constants.js";
import { readJson, writeJson } from "../infra/jsonStore.js";

/**
 * Cross-platform id cache, shared by every pair.
 *
 * This is the single most important optimisation in the tool: resolving a track
 * means a search, and a search is either an unofficial request we would rather
 * not repeat or one of only 100 official calls per day. A resolved pair is
 * remembered forever; an unresolvable one is remembered for a while so the same
 * dead lookup is not retried on every run.
 */

const emptyState = () => ({ version: STORE.SCHEMA_VERSION, bySpotify: {}, unresolved: {} });
const negativeKey = (platform, id) => `${platform}:${id}`;

/** @param {{ dataDir: string, negativeTtlMs?: number, now?: () => number }} deps */
export function createLinkStore({ dataDir, negativeTtlMs = SAFETY.NEGATIVE_CACHE_TTL_MS, now = Date.now }) {
	const path = join(dataDir, STORE.LINKS_FILE);
	let state = emptyState();
	/** @type {Map<string, string>} youtubeId -> spotifyId, rebuilt on load */
	let reverse = new Map();
	let dirty = false;

	function reindex() {
		reverse = new Map(
			Object.entries(state.bySpotify).map(([spotifyId, entry]) => [entry.youtubeId, spotifyId]),
		);
	}

	async function load() {
		const stored = await readJson(path, null);
		state = stored.ok && stored.value?.version === STORE.SCHEMA_VERSION ? stored.value : emptyState();
		reindex();
		return state;
	}

	function remember({ spotifyId, youtubeId, score = null }) {
		if (!spotifyId || !youtubeId) return;
		state.bySpotify[spotifyId] = { youtubeId, score, at: now() };
		reverse.set(youtubeId, spotifyId);
		delete state.unresolved[negativeKey(PLATFORM.SPOTIFY, spotifyId)];
		delete state.unresolved[negativeKey(PLATFORM.YOUTUBE, youtubeId)];
		dirty = true;
	}

	function rememberUnresolvable(platform, id, reason) {
		state.unresolved[negativeKey(platform, id)] = { at: now(), reason };
		dirty = true;
	}

	function isUnresolvable(platform, id) {
		const entry = state.unresolved[negativeKey(platform, id)];
		if (!entry) return false;
		if (now() - entry.at > negativeTtlMs) {
			delete state.unresolved[negativeKey(platform, id)];
			dirty = true;
			return false;
		}
		return true;
	}

	/** Drops a stale mapping, e.g. after the video turned out to be undeletable/unplayable. */
	function forget(spotifyId) {
		const entry = state.bySpotify[spotifyId];
		if (!entry) return;
		reverse.delete(entry.youtubeId);
		delete state.bySpotify[spotifyId];
		dirty = true;
	}

	async function save() {
		if (!dirty) return;
		await writeJson(path, state);
		dirty = false;
	}

	return {
		load,
		save,
		remember,
		forget,
		rememberUnresolvable,
		isUnresolvable,
		getYoutubeId: (spotifyId) => state.bySpotify[spotifyId]?.youtubeId ?? null,
		getSpotifyId: (youtubeId) => reverse.get(youtubeId) ?? null,
		stats: () => ({
			mapped: Object.keys(state.bySpotify).length,
			unresolved: Object.keys(state.unresolved).length,
		}),
	};
}
