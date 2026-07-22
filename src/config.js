import { resolve } from "node:path";

import { DIRECTION, ERROR_CODE, RESOLVER, SPOTIFY, SPOTIFY_SOURCE, YOUTUBE } from "./constants.js";
import { fail, ok } from "./core/result.js";
import { readJson } from "./infra/jsonStore.js";

/**
 * Config is read and validated exactly once, here, and passed down as plain
 * values. Nothing further down reads process.env.
 *
 * Secrets come from the environment; everything else from config.json.
 */

const SPOTIFY_ID_PATTERN = /^[A-Za-z0-9]{22}$/;

/** Accepts a raw id, a spotify: URI, or a share URL. */
export function extractSpotifyPlaylistId(value) {
	if (!value) return null;
	if (SPOTIFY_ID_PATTERN.test(value)) return value;
	const match = /playlist[:/]([A-Za-z0-9]{22})/.exec(value);
	return match ? match[1] : null;
}

/** Accepts a raw id or any YouTube/YouTube Music URL carrying ?list=. */
export function extractYoutubePlaylistId(value) {
	if (!value) return null;
	if (!value.includes("://")) return value;
	try {
		return new URL(value).searchParams.get("list");
	} catch {
		return null;
	}
}

function validatePair(raw, index, errors) {
	const where = `pairs[${index}]`;
	const spotifyPlaylistId = extractSpotifyPlaylistId(raw.spotifyPlaylistId);
	const youtubePlaylistId = extractYoutubePlaylistId(raw.youtubePlaylistId);
	const direction = raw.direction ?? DIRECTION.BOTH;

	if (!raw.name) errors.push(`${where}.name is required`);
	if (!spotifyPlaylistId) errors.push(`${where}.spotifyPlaylistId is not a valid playlist id or URL`);
	if (!youtubePlaylistId) errors.push(`${where}.youtubePlaylistId is not a valid playlist id or URL`);
	if (!Object.values(DIRECTION).includes(direction)) {
		errors.push(`${where}.direction must be one of ${Object.values(DIRECTION).join(", ")}`);
	}

	return {
		name: raw.name,
		spotifyPlaylistId,
		youtubePlaylistId,
		direction,
		propagateDeletes: raw.propagateDeletes !== false,
	};
}

/**
 * @param {{ configPath?: string, env?: NodeJS.ProcessEnv }} [options]
 * @returns {Promise<import("./core/result.js").Result<object>>}
 */
export async function loadConfig({ configPath = "config.json", env = process.env } = {}) {
	const file = await readJson(resolve(configPath), null);
	if (!file.ok) return file;
	if (!file.value) {
		return fail(ERROR_CODE.CONFIG, `No config file at ${resolve(configPath)}; copy config.example.json`);
	}

	const raw = file.value;
	const errors = [];

	const spotifySource = raw.spotify?.source ?? SPOTIFY_SOURCE.PUBLIC;
	if (!Object.values(SPOTIFY_SOURCE).includes(spotifySource)) {
		errors.push(`spotify.source must be one of ${Object.values(SPOTIFY_SOURCE).join(", ")}`);
	}
	// The public reader needs no credentials; the API reader cannot work without them.
	if (spotifySource === SPOTIFY_SOURCE.API && !env.SPOTIFY_CLIENT_ID) {
		errors.push("SPOTIFY_CLIENT_ID is not set (required for spotify.source \"api\")");
	}
	if (!env.GOOGLE_CLIENT_ID) errors.push("GOOGLE_CLIENT_ID is not set");
	if (!env.GOOGLE_CLIENT_SECRET) errors.push("GOOGLE_CLIENT_SECRET is not set");
	if (!Array.isArray(raw.pairs) || raw.pairs.length === 0) errors.push("config.pairs must list at least one pair");

	const pairs = (Array.isArray(raw.pairs) ? raw.pairs : []).map((pair, index) => validatePair(pair, index, errors));

	// A read-only source cannot service a pair that writes back to Spotify.
	if (spotifySource === SPOTIFY_SOURCE.PUBLIC) {
		for (const pair of pairs) {
			if (pair.direction !== DIRECTION.TO_YOUTUBE) {
				errors.push(
					`pair "${pair.name}" uses direction "${pair.direction}", but spotify.source "public" is read-only. ` +
						`Set direction to "${DIRECTION.TO_YOUTUBE}".`,
				);
			}
		}
	}

	const names = new Set();
	for (const pair of pairs) {
		if (names.has(pair.name)) errors.push(`duplicate pair name "${pair.name}"`);
		names.add(pair.name);
	}

	const resolvers = raw.resolvers ?? [RESOLVER.YTMUSIC, RESOLVER.YTDATA];
	for (const name of resolvers) {
		if (!Object.values(RESOLVER).includes(name)) errors.push(`unknown resolver "${name}"`);
	}

	if (errors.length > 0) return fail(ERROR_CODE.CONFIG, `Invalid configuration:\n  - ${errors.join("\n  - ")}`);

	return ok({
		dataDir: resolve(raw.dataDir ?? "./data"),
		logLevel: env.LOG_LEVEL ?? raw.logLevel ?? "info",
		spotify: {
			source: spotifySource,
			clientId: env.SPOTIFY_CLIENT_ID,
			redirectUri: env.SPOTIFY_REDIRECT_URI ?? raw.spotify?.redirectUri ?? SPOTIFY.DEFAULT_REDIRECT_URI,
		},
		youtube: {
			clientId: env.GOOGLE_CLIENT_ID,
			clientSecret: env.GOOGLE_CLIENT_SECRET,
			redirectUri: env.GOOGLE_REDIRECT_URI ?? raw.youtube?.redirectUri ?? YOUTUBE.DEFAULT_REDIRECT_URI,
			dailyUnits: raw.youtube?.dailyUnits ?? YOUTUBE.QUOTA.DAILY_UNITS,
			dailySearchCalls: raw.youtube?.dailySearchCalls ?? YOUTUBE.QUOTA.DAILY_SEARCH_CALLS,
		},
		resolvers,
		matching: {
			minScore: raw.matching?.minScore,
			durationToleranceMs: raw.matching?.durationToleranceMs,
		},
		safety: {
			maxDeleteRatio: raw.safety?.maxDeleteRatio,
			minDeletesAllowed: raw.safety?.minDeletesAllowed,
		},
		pairs,
	});
}
