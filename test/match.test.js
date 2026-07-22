import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { rankCandidates, scoreCandidate } from "../src/core/match.js";
import { PLATFORM } from "../src/constants.js";
import { createTrack, normalizeArtist, normalizeTitle, parseIsoDurationMs } from "../src/core/track.js";

const spotify = (title, artists, durationMs) =>
	createTrack({ platform: PLATFORM.SPOTIFY, id: "s1", title, artists, durationMs });
const youtube = (id, title, artists, durationMs) =>
	createTrack({ platform: PLATFORM.YOUTUBE, id, title, artists, durationMs });

describe("normalisation", () => {
	it("drops decoration that carries no identity", () => {
		assert.equal(normalizeTitle("Blinding Lights (Official Video)"), "blinding lights");
		assert.equal(normalizeTitle("Bohemian Rhapsody - Remastered 2011"), "bohemian rhapsody");
		assert.equal(normalizeTitle("Levitating (feat. DaBaby)"), "levitating");
		assert.equal(normalizeTitle("Take On Me [Remastered in 4K]"), "take on me");
	});

	it("keeps groups that change which recording is meant", () => {
		assert.equal(normalizeTitle("Nightcall (Kavinsky Remix)"), "nightcall kavinsky remix");
		assert.equal(normalizeTitle("Song (Live in Paris)"), "song live in paris");
	});

	it("folds diacritics and channel suffixes", () => {
		assert.equal(normalizeTitle("Björk - Jóga"), "bjork joga");
		assert.equal(normalizeArtist("Daft Punk - Topic"), "daft punk");
	});

	it("parses ISO-8601 durations", () => {
		assert.equal(parseIsoDurationMs("PT4M13S"), 253_000);
		assert.equal(parseIsoDurationMs("PT1H2M3S"), 3_723_000);
		assert.equal(parseIsoDurationMs(null), null);
	});
});

describe("scoring", () => {
	it("scores the official upload above a cover with the same title", () => {
		const source = spotify("Blinding Lights", ["The Weeknd"], 200_040);
		const official = youtube("v1", "Blinding Lights", ["The Weeknd - Topic"], 200_000);
		const cover = youtube("v2", "Blinding Lights", ["Some Guy With A Piano"], 198_000);
		assert.ok(scoreCandidate(source, official) > scoreCandidate(source, cover));
	});

	it("rejects a same-artist different-song candidate", () => {
		const source = spotify("Instant Crush", ["Daft Punk"], 337_000);
		const other = youtube("v3", "Get Lucky", ["Daft Punk - Topic"], 369_000);
		assert.equal(rankCandidates(source, [other]).length, 0);
	});

	it("uses duration to break a tie between an edit and the album version", () => {
		const source = spotify("Around The World", ["Daft Punk"], 429_000);
		const album = youtube("v4", "Around The World", ["Daft Punk - Topic"], 428_000);
		const edit = youtube("v5", "Around The World", ["Daft Punk - Topic"], 240_000);
		const [best] = rankCandidates(source, [edit, album]);
		assert.equal(best.track.id, "v4");
	});

	it("matches a YouTube title that embeds the artist", () => {
		const source = spotify("Midnight City", ["M83"], 244_000);
		const candidate = youtube("v6", "M83 - Midnight City (Official Video)", ["M83VEVO"], 245_000);
		assert.ok(rankCandidates(source, [candidate]).length === 1);
	});
});
