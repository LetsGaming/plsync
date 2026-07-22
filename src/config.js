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
/**
 * Ids that must never reach a real sync. The first is Spotify's "Today's Top
 * Hits", which earlier versions of config.example.json used as sample data: it
 * is a valid playlist, so nothing else would have caught it, and leaving it in
 * place silently syncs 50 chart songs instead of your own.
 */
const SPOTIFY_SAMPLE_IDS = new Set(["37i9dQZF1DXcBWIGoYBM5M"]);

/** Accepts a raw id, a spotify: URI, or a share URL. */
export function extractSpotifyPlaylistId(value) {
	if (!value) return null;
	if (SPOTIFY_ID_PATTERN.test(value)) return value;
	const match = /playlist[:/]([A-Za-z0-9]{22})/.exec(value);
	return match ? match[1] : null;
}

const YOUTUBE_PLAYLIST_ID = /^[A-Za-z0-9_-]{12,}$/;
/** System playlists YouTube refuses to modify through the Data API. */
const YOUTUBE_SYSTEM_PLAYLISTS = new Set(["LM", "WL", "HL"]);
const EXAMPLE_PLACEHOLDER = /^PLx{4,}$/i;

/** Accepts a raw id or any YouTube/YouTube Music URL carrying ?list=. */
export function extractYoutubePlaylistId(value) {
	if (!value) return null;
	let id = value;
	if (value.includes("://")) {
		try {
			id = new URL(value).searchParams.get("list") ?? "";
		} catch {
			return null;
		}
	}
	// YouTube Music browse ids prefix the real playlist id with "VL".
	if (id.startsWith("VL")) id = id.slice(2);
	return id || null;
}

/**
 * Shared by the config loader and the setup wizard so both reject the same
 * things, with the same wording.
 *
 * @param {string|null|undefined} value @returns {string|null} the problem, or null if fine
 */
export function spotifyPlaylistProblem(value) {
	const id = extractSpotifyPlaylistId(value);
	if (!id) return "not a valid Spotify playlist id or URL";
	if (SPOTIFY_SAMPLE_IDS.has(id)) {
		return "that is the sample playlist (Spotify's \"Today's Top Hits\"), not yours";
	}
	return null;
}

/** @param {string|null|undefined} value @returns {string|null} */
export function youtubePlaylistProblem(value) {
	const id = extractYoutubePlaylistId(value);
	if (!id) return 'missing, or the URL has no "list=" parameter';
	if (EXAMPLE_PLACEHOLDER.test(id)) return "still the example placeholder";
	if (YOUTUBE_SYSTEM_PLAYLISTS.has(id)) {
		return `"${id}" is a system playlist (Liked Music / Watch Later); the API cannot modify these`;
	}
	if (!YOUTUBE_PLAYLIST_ID.test(id)) {
		return `"${id}" does not look like a playlist id; copy the list= value out of the YouTube Music URL`;
	}
	return null;
}

/** @returns {object} the normalised pair; problems are appended to `errors` */
function validatePair(raw, index, errors) {
	const where = `pairs[${index}]`;
	const direction = raw.direction ?? DIRECTION.BOTH;

	if (!raw.name) errors.push(`${where}.name is required`);

	const spotifyProblem = spotifyPlaylistProblem(raw.spotifyPlaylistId);
	if (spotifyProblem) errors.push(`${where}.spotifyPlaylistId: ${spotifyProblem}`);

	const youtubeProblem = youtubePlaylistProblem(raw.youtubePlaylistId);
	if (youtubeProblem) errors.push(`${where}.youtubePlaylistId: ${youtubeProblem}`);

	if (!Object.values(DIRECTION).includes(direction)) {
		errors.push(`${where}.direction must be one of ${Object.values(DIRECTION).join(", ")}`);
	}

	return {
		name: raw.name,
		spotifyPlaylistId: extractSpotifyPlaylistId(raw.spotifyPlaylistId),
		youtubePlaylistId: extractYoutubePlaylistId(raw.youtubePlaylistId),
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
	// Credentials come from the environment, or from the config file when the
	// tool is handed to someone else preconfigured.
	const googleClientId = env.GOOGLE_CLIENT_ID ?? raw.youtube?.clientId;
	const googleClientSecret = env.GOOGLE_CLIENT_SECRET ?? raw.youtube?.clientSecret;
	const spotifyClientId = env.SPOTIFY_CLIENT_ID ?? raw.spotify?.clientId;

	if (spotifySource === SPOTIFY_SOURCE.API && !spotifyClientId) {
		errors.push("No Spotify client id (SPOTIFY_CLIENT_ID or spotify.clientId), required for spotify.source \"api\"");
	}
	if (!googleClientId) errors.push("No Google client id (set GOOGLE_CLIENT_ID or youtube.clientId in config.json)");
	if (!googleClientSecret) {
		errors.push("No Google client secret (set GOOGLE_CLIENT_SECRET or youtube.clientSecret in config.json)");
	}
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
		/** The parsed file as written, needed when reshaping it for someone else. */
		raw,
		dataDir: resolve(raw.dataDir ?? "./data"),
		logLevel: env.LOG_LEVEL ?? raw.logLevel ?? "info",
		spotify: {
			source: spotifySource,
			clientId: spotifyClientId,
			redirectUri: env.SPOTIFY_REDIRECT_URI ?? raw.spotify?.redirectUri ?? SPOTIFY.DEFAULT_REDIRECT_URI,
		},
		youtube: {
			clientId: googleClientId,
			clientSecret: googleClientSecret,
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
