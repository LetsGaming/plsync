/**
 * Single source of truth for every literal that crosses a module boundary.
 * Nothing in this file may import from the rest of the codebase.
 */

export const PLATFORM = Object.freeze({
	SPOTIFY: "spotify",
	YOUTUBE: "youtube",
});

export const DIRECTION = Object.freeze({
	BOTH: "both",
	TO_YOUTUBE: "to-youtube",
	TO_SPOTIFY: "to-spotify",
});

export const ERROR_CODE = Object.freeze({
	AUTH: "auth",
	CONFIG: "config",
	HTTP: "http",
	NETWORK: "network",
	NOT_FOUND: "not_found",
	PARSE: "parse",
	QUOTA: "quota",
	RATE_LIMIT: "rate_limit",
	SAFETY: "safety",
	TIMEOUT: "timeout",
	UNSUPPORTED: "unsupported",
});

export const HTTP = Object.freeze({
	TIMEOUT_MS: 15_000,
	MAX_RETRIES: 4,
	BACKOFF_BASE_MS: 500,
	BACKOFF_MAX_MS: 20_000,
	RETRY_AFTER_CAP_MS: 60_000,
	STATUS: Object.freeze({
		NOT_MODIFIED: 304,
		UNAUTHORIZED: 401,
		FORBIDDEN: 403,
		NOT_FOUND: 404,
		TOO_MANY_REQUESTS: 429,
		SERVER_ERROR_MIN: 500,
	}),
});

export const SPOTIFY = Object.freeze({
	API_BASE: "https://api.spotify.com/v1",
	AUTHORIZE_URL: "https://accounts.spotify.com/authorize",
	TOKEN_URL: "https://accounts.spotify.com/api/token",
	// Playlist read/write only. Playback scopes would require Premium; these do not.
	SCOPES: [
		"playlist-read-private",
		"playlist-read-collaborative",
		"playlist-modify-private",
		"playlist-modify-public",
	],
	// Spotify caps playlist item pages at 100 and bulk track writes at 100 URIs.
	PAGE_SIZE: 100,
	WRITE_CHUNK_SIZE: 100,
	SEARCH_LIMIT: 10,
	// localhost is rejected since 2025-04-09; the IPv4 literal is the only allowed HTTP redirect.
	DEFAULT_REDIRECT_URI: "http://127.0.0.1:8888/callback",
	TOKEN_REFRESH_MARGIN_MS: 60_000,
});

export const YOUTUBE = Object.freeze({
	API_BASE: "https://www.googleapis.com/youtube/v3",
	AUTHORIZE_URL: "https://accounts.google.com/o/oauth2/v2/auth",
	TOKEN_URL: "https://oauth2.googleapis.com/token",
	SCOPES: ["https://www.googleapis.com/auth/youtube"],
	DEFAULT_REDIRECT_URI: "http://127.0.0.1:8889/callback",
	PAGE_SIZE: 50,
	VIDEO_LOOKUP_CHUNK_SIZE: 50,
	SEARCH_LIMIT: 10,
	MUSIC_CATEGORY_ID: "10",
	TOPIC_CHANNEL_SUFFIX: " - topic",
	UNAVAILABLE_TITLES: Object.freeze(["deleted video", "private video"]),
	TOKEN_REFRESH_MARGIN_MS: 60_000,
	/**
	 * Google runs three independent daily buckets, not one. Blowing the search
	 * bucket does not touch the unit pool and vice versa.
	 * @see https://developers.google.com/youtube/v3/getting-started
	 */
	QUOTA: Object.freeze({
		DAILY_UNITS: 10_000,
		DAILY_SEARCH_CALLS: 100,
		RESET_TIMEZONE: "America/Los_Angeles",
		COST: Object.freeze({
			LIST: 1,
			INSERT: 50,
			DELETE: 50,
			SEARCH: 100,
		}),
	}),
});

export const MATCH = Object.freeze({
	MIN_SCORE: 0.62,
	DURATION_TOLERANCE_MS: 8_000,
	NEUTRAL_DURATION_SCORE: 0.5,
	WEIGHT: Object.freeze({ TITLE: 0.5, ARTIST: 0.35, DURATION: 0.15 }),
});

export const SAFETY = Object.freeze({
	// A partially-read playlist must never be able to wipe the other side.
	MAX_DELETE_RATIO: 0.25,
	MIN_DELETES_ALLOWED: 5,
	NEGATIVE_CACHE_TTL_MS: 14 * 24 * 60 * 60 * 1000,
});

export const STORE = Object.freeze({
	SCHEMA_VERSION: 1,
	FILE_MODE: 0o600,
	DIR_MODE: 0o700,
	LINKS_FILE: "links.json",
	STATE_FILE: "sync-state.json",
	QUOTA_FILE: "quota.json",
	tokenFile: (platform) => `tokens.${platform}.json`,
});

/**
 * How the Spotify side is read. "api" needs a developer app, which since
 * February 2026 needs the app owner to hold Premium. "public" reads the
 * anonymous embed page instead: no app, no Premium, but read-only and
 * public playlists only.
 */
export const SPOTIFY_SOURCE = Object.freeze({
	API: "api",
	PUBLIC: "public",
});

export const RESOLVER = Object.freeze({
	YTMUSIC: "ytmusic",
	YTDATA: "ytdata",
});

export const EXIT_CODE = Object.freeze({
	OK: 0,
	FAILURE: 1,
	USAGE: 2,
	PARTIAL: 3,
});
