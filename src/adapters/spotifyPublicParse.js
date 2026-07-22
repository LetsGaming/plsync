import { ERROR_CODE, PLATFORM } from "../constants.js";
import { fail, ok } from "../core/result.js";
import { createTrack } from "../core/track.js";

/**
 * Pure parsing of Spotify's public embed page.
 *
 * The page ships a JSON island containing the playlist, its track list and an
 * anonymous web-player token. The exact path to that data has moved several
 * times across Spotify's frontend rewrites, so nothing here hardcodes a path:
 * we parse every JSON script tag and walk the result looking for data that is
 * *shaped* like a track list. Shapes outlive paths.
 */

const SCRIPT_JSON = /<script[^>]*type="application\/json"[^>]*>([\s\S]*?)<\/script>/gi;
const SCRIPT_ANY = /<script[^>]*>([\s\S]*?)<\/script>/gi;
const TRACK_URI = /^spotify:track:([A-Za-z0-9]{22})$/;
/** Subtitles arrive as "Artist A, Artist B" or occasionally "Artist • Album". */
const ARTIST_SEPARATOR = /\s*[,;•]\s*|\s+&\s+|\s+feat\.?\s+/i;

/** @param {string} html @returns {unknown[]} every JSON island the page carries */
export function extractJsonIslands(html) {
	const islands = [];
	for (const pattern of [SCRIPT_JSON, SCRIPT_ANY]) {
		pattern.lastIndex = 0;
		for (const match of html.matchAll(pattern)) {
			const body = match[1].trim();
			if (!body.startsWith("{") && !body.startsWith("[")) continue;
			try {
				islands.push(JSON.parse(body));
			} catch {
				// Inline scripts that are not pure JSON are expected; skip them.
			}
		}
		if (islands.length > 0) break;
	}
	return islands;
}

/** Depth-first walk over every object and array node. */
function* walk(node, depth = 0) {
	if (depth > 40 || node === null || typeof node !== "object") return;
	yield node;
	for (const child of Array.isArray(node) ? node : Object.values(node)) {
		yield* walk(child, depth + 1);
	}
}

const isTrackEntry = (value) =>
	value !== null &&
	typeof value === "object" &&
	typeof value.uri === "string" &&
	TRACK_URI.test(value.uri);

/**
 * The longest array of track-shaped entries anywhere in the payload. Length is
 * the tiebreaker because the page also embeds short "related content" lists.
 *
 * @param {unknown} root @returns {object[]}
 */
export function findTrackList(root) {
	let best = [];
	for (const node of walk(root)) {
		if (!Array.isArray(node) || node.length <= best.length) continue;
		if (node.every(isTrackEntry)) best = node;
	}
	return best;
}

/** @param {unknown} root @returns {{ token: string, expiresAt: number|null }|null} */
export function findAnonymousToken(root) {
	for (const node of walk(root)) {
		if (Array.isArray(node)) continue;
		const token = node.accessToken ?? node.access_token;
		if (typeof token !== "string" || token.length < 20) continue;
		const expiry = node.accessTokenExpirationTimestampMs ?? node.expirationTimestampMs ?? null;
		return { token, expiresAt: typeof expiry === "number" ? expiry : null };
	}
	return null;
}

/**
 * The playlist's own name. Reading the wrong playlist is otherwise silent, so
 * every read reports what it actually opened.
 *
 * @param {unknown} root @returns {string|null}
 */
export function findPlaylistName(root) {
	for (const node of walk(root)) {
		if (Array.isArray(node) || node === null) continue;
		const name = node.name ?? node.title;
		if (typeof name !== "string" || name.trim() === "") continue;
		const looksLikePlaylist =
			node.type === "playlist" || Array.isArray(node.trackList) || Array.isArray(node.items);
		if (looksLikePlaylist) return name;
	}
	return null;
}

/** Total track count, used to detect a truncated embed rather than trusting it. */
export function findDeclaredTotal(root) {
	for (const node of walk(root)) {
		if (Array.isArray(node) || node === null) continue;
		for (const key of ["trackCount", "totalCount", "total"]) {
			if (typeof node[key] === "number" && node[key] > 0) return node[key];
		}
	}
	return null;
}

/** @param {object} entry @returns {string[]} */
function readArtists(entry) {
	if (Array.isArray(entry.artists)) {
		const named = entry.artists.map((artist) => artist?.name ?? artist?.profile?.name).filter(Boolean);
		if (named.length > 0) return named;
	}
	if (typeof entry.subtitle === "string" && entry.subtitle.trim() !== "") {
		return entry.subtitle.split(ARTIST_SEPARATOR).map((name) => name.trim()).filter(Boolean);
	}
	return [];
}

/** Embed durations are milliseconds; some shapes report seconds instead. */
function readDurationMs(entry) {
	const raw = entry.duration ?? entry.durationMs ?? entry.duration_ms ?? null;
	if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return null;
	return raw < 10_000 ? Math.round(raw * 1000) : Math.round(raw);
}

/** @param {object} entry @returns {import("../core/track.js").Track|null} */
export function toTrack(entry) {
	const id = TRACK_URI.exec(entry.uri)?.[1];
	const title = entry.title ?? entry.name;
	if (!id || typeof title !== "string") return null;
	return createTrack({
		platform: PLATFORM.SPOTIFY,
		id,
		title,
		artists: readArtists(entry),
		durationMs: readDurationMs(entry),
		album: entry.album?.name ?? null,
	});
}

/**
 * @param {string} html
 * @returns {import("../core/result.js").Result<{ tracks: import("../core/track.js").Track[],
 *   token: {token: string, expiresAt: number|null}|null, declaredTotal: number|null }>}
 */
export function parseEmbedPage(html) {
	const islands = extractJsonIslands(html);
	if (islands.length === 0) {
		return fail(ERROR_CODE.PARSE, "Embed page carried no JSON island; the page shape has changed");
	}

	let tracks = [];
	let token = null;
	let declaredTotal = null;
	let name = null;

	for (const island of islands) {
		const found = findTrackList(island);
		if (found.length > tracks.length) tracks = found;
		token ??= findAnonymousToken(island);
		declaredTotal ??= findDeclaredTotal(island);
		name ??= findPlaylistName(island);
	}

	if (tracks.length === 0) {
		return fail(
			ERROR_CODE.PARSE,
			"No track list found in the embed page. Is the playlist public? Run `plsync debug-embed <id>` to inspect.",
		);
	}

	return ok({ name, tracks: tracks.map(toTrack).filter(Boolean), token, declaredTotal });
}
