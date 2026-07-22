import { DIRECTION, SPOTIFY_SOURCE, YOUTUBE } from "../constants.js";

/**
 * Builds a copy of this tool that is safe to hand to someone else.
 *
 * Both lists below are allowlists, deliberately. A denylist ("everything except
 * data/") fails open: anything added later is shared by default, and the one
 * file that must never travel - data/tokens.youtube.json, which grants full
 * access to your YouTube account - is exactly the kind of thing that gets added
 * later. An allowlist fails closed.
 */

/** Paths copied verbatim into the bundle. */
export const SHAREABLE_PATHS = Object.freeze(["src", "test", "package.json", "README.md", ".gitignore"]);

/** Anything matching these must never appear in the output; checked after copying. */
export const FORBIDDEN_IN_BUNDLE = Object.freeze([/tokens?\..*\.json$/i, /(^|[/\\])\.env$/i, /(^|[/\\])data([/\\]|$)/i]);

const PLACEHOLDER = Object.freeze({
	spotify: "PASTE_YOUR_SPOTIFY_PLAYLIST_URL_HERE",
	youtube: "PASTE_YOUR_YOUTUBE_MUSIC_PLAYLIST_URL_HERE",
});

/**
 * Reshapes your config into the recipient's starting config: your Google
 * credentials travel (that is the whole point), your playlists do not, and
 * nothing else comes along by accident.
 *
 * Credentials are passed in resolved rather than read from `raw`, because they
 * legitimately live in either config.json or the environment, and a bundle that
 * silently ships an empty client id is worse than one that refuses to build.
 *
 * @param {object} raw the parsed config.json, for the non-secret preferences
 * @param {object} options
 * @param {{ clientId: string, clientSecret: string, redirectUri?: string }} options.credentials
 * @param {number} [options.dailyUnits] a lower per-copy budget, since the
 *   project's quota is shared by everyone you hand this to
 * @returns {object}
 */
export function buildSharedConfig(raw, { credentials, dailyUnits } = {}) {
	return {
		dataDir: "./data",
		logLevel: "info",
		spotify: { source: raw.spotify?.source ?? SPOTIFY_SOURCE.PUBLIC },
		youtube: {
			clientId: credentials?.clientId ?? "",
			clientSecret: credentials?.clientSecret ?? "",
			redirectUri: credentials?.redirectUri ?? YOUTUBE.DEFAULT_REDIRECT_URI,
			dailyUnits: dailyUnits ?? raw.youtube?.dailyUnits ?? YOUTUBE.QUOTA.DAILY_UNITS,
			dailySearchCalls: raw.youtube?.dailySearchCalls ?? YOUTUBE.QUOTA.DAILY_SEARCH_CALLS,
		},
		resolvers: raw.resolvers ?? ["ytmusic", "ytdata"],
		matching: raw.matching ?? {},
		safety: raw.safety ?? {},
		pairs: [
			{
				name: "main",
				spotifyPlaylistId: PLACEHOLDER.spotify,
				youtubePlaylistId: PLACEHOLDER.youtube,
				direction: DIRECTION.TO_YOUTUBE,
				propagateDeletes: true,
			},
		],
	};
}

/** @param {string[]} paths relative paths present in the bundle @returns {string[]} offenders */
export function findForbidden(paths) {
	return paths.filter((path) => FORBIDDEN_IN_BUNDLE.some((pattern) => pattern.test(path)));
}

export const __testing = { PLACEHOLDER };
