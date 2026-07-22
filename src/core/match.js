import { MATCH } from "../constants.js";
import { normalizeArtist, normalizeTitle } from "./track.js";

/**
 * Pure scoring for "is this YouTube result the same song as this Spotify track?".
 * Kept free of I/O so it can be tuned against fixtures without network access.
 */

/** @param {string} value @returns {Set<string>} */
function bigrams(value) {
	const padded = ` ${value} `;
	const set = new Set();
	for (let index = 0; index < padded.length - 1; index += 1) {
		set.add(padded.slice(index, index + 2));
	}
	return set;
}

/** @param {Set<T>} left @param {Set<T>} right @returns {number} @template T */
function intersectionSize(left, right) {
	let count = 0;
	for (const item of left) {
		if (right.has(item)) count += 1;
	}
	return count;
}

/** Sorensen-Dice coefficient over character bigrams. @returns {number} 0..1 */
export function diceSimilarity(left, right) {
	if (left === right) return 1;
	if (!left || !right) return 0;
	const a = bigrams(left);
	const b = bigrams(right);
	return (2 * intersectionSize(a, b)) / (a.size + b.size);
}

/** Jaccard over word tokens, which tolerates reordering ("Artist - Song" vs "Song"). @returns {number} 0..1 */
export function tokenSimilarity(left, right) {
	if (!left || !right) return 0;
	const a = new Set(left.split(" ").filter(Boolean));
	const b = new Set(right.split(" ").filter(Boolean));
	if (a.size === 0 || b.size === 0) return 0;
	const shared = intersectionSize(a, b);
	return shared / (a.size + b.size - shared);
}

/**
 * YouTube titles routinely embed the artist ("Artist - Song (Official Video)"),
 * so full containment of one normalised title in the other counts as a match.
 */
export function titleSimilarity(left, right) {
	if (!left || !right) return 0;
	const contained = left.includes(right) || right.includes(left);
	return Math.max(diceSimilarity(left, right), tokenSimilarity(left, right), contained ? 0.9 : 0);
}

/** Best pairwise similarity across both artist lists. @returns {number} 0..1 */
export function artistSimilarity(leftArtists, rightArtists) {
	if (leftArtists.length === 0 || rightArtists.length === 0) return MATCH.NEUTRAL_DURATION_SCORE;
	let best = 0;
	for (const left of leftArtists) {
		for (const right of rightArtists) {
			best = Math.max(best, titleSimilarity(normalizeArtist(left), normalizeArtist(right)));
			if (best === 1) return best;
		}
	}
	return best;
}

/**
 * Linear falloff over the tolerance window. A missing duration on either side
 * scores neutral rather than zero, so unknown metadata cannot veto a match.
 */
export function durationSimilarity(leftMs, rightMs, toleranceMs = MATCH.DURATION_TOLERANCE_MS) {
	if (leftMs == null || rightMs == null) return MATCH.NEUTRAL_DURATION_SCORE;
	const delta = Math.abs(leftMs - rightMs);
	if (delta >= toleranceMs) return 0;
	return 1 - delta / toleranceMs;
}

/**
 * @param {import("./track.js").Track} source
 * @param {import("./track.js").Track} candidate
 * @param {{ durationToleranceMs?: number }} [options]
 * @returns {number} 0..1
 */
export function scoreCandidate(source, candidate, options = {}) {
	const title = titleSimilarity(normalizeTitle(source.title), normalizeTitle(candidate.title));
	const artist = artistSimilarity(source.artists, candidate.artists);
	const duration = durationSimilarity(source.durationMs, candidate.durationMs, options.durationToleranceMs);
	return (
		title * MATCH.WEIGHT.TITLE + artist * MATCH.WEIGHT.ARTIST + duration * MATCH.WEIGHT.DURATION
	);
}

/**
 * @param {import("./track.js").Track} source
 * @param {import("./track.js").Track[]} candidates
 * @param {{ minScore?: number, durationToleranceMs?: number }} [options]
 * @returns {{ track: import("./track.js").Track, score: number }[]} best first, already filtered
 */
export function rankCandidates(source, candidates, options = {}) {
	const minScore = options.minScore ?? MATCH.MIN_SCORE;
	return candidates
		.map((track) => ({ track, score: scoreCandidate(source, track, options) }))
		.filter((entry) => entry.score >= minScore)
		.sort((left, right) => right.score - left.score);
}
