/**
 * Domain model + pure text normalisation. No I/O, no platform SDKs.
 */

/**
 * @typedef {object} Track
 * @property {string} platform     PLATFORM.SPOTIFY | PLATFORM.YOUTUBE
 * @property {string} id           Spotify track id, or YouTube video id
 * @property {string|null} itemId  YouTube playlistItem id (needed to delete); null on Spotify
 * @property {string} title
 * @property {string[]} artists
 * @property {number|null} durationMs
 * @property {string|null} album
 * @property {string|null} isrc
 */

/**
 * Bracketed groups made only of these words carry no identity and are dropped
 * before comparison, so "Song (Official Video)" and "Song" match.
 */
const NOISE_WORDS =
	"official|officiel|video|videoclip|music|audio|lyric|lyrics|visualizer|visualiser|hd|hq|4k|8k|full|version|remaster|remastered|mv|clip|explicit|clean|radio edit|album version|single version|anniversary|edition|out now|color coded|colour coded|free download";

/** Filler that may glue noise words together without making the group meaningful. */
const NOISE_FILLER = "in|the|and|for|of|a";

const NOISE_GROUP = new RegExp(
	`^\\s*(?:\\d{4}\\s*)?(?:${NOISE_WORDS})(?:[\\s\\-/&,]+(?:\\d{4}|${NOISE_FILLER}|${NOISE_WORDS}))*\\s*$`,
	"i",
);
const BRACKET_GROUP = /[([{]([^()[\]{}]*)[)\]}]/g;
const TRAILING_NOISE_SEGMENT = new RegExp(`\\s[-\u2013\u2014]\\s*(?:\\d{4}\\s*)?(?:${NOISE_WORDS})(?:[\\s\\-/&,]+(?:\\d{4}|${NOISE_WORDS}))*\\s*$`, "i");
const FEATURE_BRACKET = /[([{]\s*(?:feat|ft|featuring|with)\b[^)\]}]*[)\]}]/gi;
const FEATURE_TAIL = /\s(?:feat|ft|featuring)\.?\s.+$/i;
const CHANNEL_SUFFIX = /\s*[-\u2013\u2014]\s*topic\s*$|\s*vevo\s*$|\s*official\s*$/i;
const NON_WORD = /[^\p{L}\p{N}\s]/gu;
const WHITESPACE = /\s+/g;
const ISO_DURATION = /^P(?:(\d+)D)?T?(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?$/;

const MS_PER_SECOND = 1000;
const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR = 3600;
const SECONDS_PER_DAY = 86_400;

/** Strips diacritics and unifies the symbols that differ between the two catalogues. */
function foldText(value) {
	return value
		.normalize("NFKD")
		.replace(/\p{Diacritic}/gu, "")
		.replace(/[\u2019\u2018`\u00b4]/g, "'")
		.replace(/[\u201c\u201d]/g, '"')
		.replace(/&/g, " and ")
		.toLowerCase();
}

/** Removes decoration ("(Official Video)", "- 2011 Remaster", "feat. X") but keeps real words. */
export function stripDecorations(title) {
	let out = foldText(title);
	out = out.replace(FEATURE_BRACKET, " ");
	out = out.replace(BRACKET_GROUP, (whole, inner) => (NOISE_GROUP.test(inner) ? " " : ` ${inner} `));
	let previous;
	do {
		previous = out;
		out = out.replace(TRAILING_NOISE_SEGMENT, "");
	} while (out !== previous);
	out = out.replace(FEATURE_TAIL, "");
	return out.replace(WHITESPACE, " ").trim();
}

/** Comparison key: decoration-free, punctuation-free, whitespace-collapsed. */
export function normalizeTitle(title) {
	return stripDecorations(title).replace(NON_WORD, " ").replace(WHITESPACE, " ").trim();
}

/** Same treatment for artists, plus the YouTube "- Topic" / "VEVO" channel suffixes. */
export function normalizeArtist(artist) {
	return foldText(artist)
		.replace(CHANNEL_SUFFIX, "")
		.replace(NON_WORD, " ")
		.replace(WHITESPACE, " ")
		.trim();
}

/** @param {Track} track @returns {string} human-readable label for logs */
export const describeTrack = (track) => `${track.artists.join(", ") || "?"} - ${track.title}`;

/** @param {Track} track @returns {string} query string for a cross-platform search */
export function buildSearchQuery(track) {
	const primaryArtist = track.artists[0] ? normalizeArtist(track.artists[0]) : "";
	return `${primaryArtist} ${stripDecorations(track.title)}`.replace(WHITESPACE, " ").trim();
}

/** @param {string|null|undefined} value ISO-8601 duration, e.g. "PT4M13S" @returns {number|null} */
export function parseIsoDurationMs(value) {
	if (!value) return null;
	const parts = ISO_DURATION.exec(value);
	if (!parts) return null;
	const [, days, hours, minutes, seconds] = parts;
	const total =
		Number(days ?? 0) * SECONDS_PER_DAY +
		Number(hours ?? 0) * SECONDS_PER_HOUR +
		Number(minutes ?? 0) * SECONDS_PER_MINUTE +
		Number(seconds ?? 0);
	return Math.round(total * MS_PER_SECOND);
}

/** @param {object} fields @returns {Track} */
export function createTrack({
	platform,
	id,
	itemId = null,
	title,
	artists = [],
	durationMs = null,
	album = null,
	isrc = null,
}) {
	return {
		platform,
		id,
		itemId,
		title: title ?? "",
		artists: artists.filter((name) => typeof name === "string" && name.trim() !== ""),
		durationMs: Number.isFinite(durationMs) ? durationMs : null,
		album,
		isrc,
	};
}
