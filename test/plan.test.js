import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { DIRECTION, PLATFORM } from "../src/constants.js";
import { checkDeleteSafety, planSync } from "../src/core/plan.js";
import { createTrack } from "../src/core/track.js";

const s = (id) => createTrack({ platform: PLATFORM.SPOTIFY, id, title: `song ${id}`, artists: ["a"] });
const y = (id) => createTrack({ platform: PLATFORM.YOUTUBE, id, itemId: `item-${id}`, title: `song ${id}`, artists: ["a"] });
const ids = (tracks) => tracks.map((track) => track.id).sort();

describe("planSync", () => {
	it("treats everything as new on the first run and never deletes", () => {
		const plan = planSync({ previousLinks: [], spotifyTracks: [s("s1")], youtubeTracks: [y("v1")] });
		assert.deepEqual(ids(plan.addToYoutube), ["s1"]);
		assert.deepEqual(ids(plan.addToSpotify), ["v1"]);
		assert.deepEqual(plan.removeFromYoutube, []);
		assert.deepEqual(plan.removeFromSpotify, []);
		assert.equal(plan.firstRun, true);
	});

	it("propagates an addition made on Spotify", () => {
		const plan = planSync({
			previousLinks: [{ spotifyId: "s1", youtubeId: "v1" }],
			spotifyTracks: [s("s1"), s("s2")],
			youtubeTracks: [y("v1")],
		});
		assert.deepEqual(ids(plan.addToYoutube), ["s2"]);
		assert.deepEqual(plan.addToSpotify, []);
		assert.deepEqual(plan.removeFromYoutube, []);
	});

	it("propagates a deletion made on Spotify", () => {
		const plan = planSync({
			previousLinks: [
				{ spotifyId: "s1", youtubeId: "v1" },
				{ spotifyId: "s2", youtubeId: "v2" },
			],
			spotifyTracks: [s("s1")],
			youtubeTracks: [y("v1"), y("v2")],
		});
		assert.deepEqual(ids(plan.removeFromYoutube), ["v2"]);
		assert.deepEqual(plan.addToSpotify, []);
	});

	it("does nothing when a track was removed on both sides", () => {
		const plan = planSync({
			previousLinks: [{ spotifyId: "s1", youtubeId: "v1" }],
			spotifyTracks: [],
			youtubeTracks: [],
		});
		assert.deepEqual(plan.removeFromYoutube, []);
		assert.deepEqual(plan.removeFromSpotify, []);
	});

	it("keeps additions when delete propagation is disabled", () => {
		const plan = planSync({
			previousLinks: [{ spotifyId: "s1", youtubeId: "v1" }],
			spotifyTracks: [],
			youtubeTracks: [y("v1")],
			propagateDeletes: false,
		});
		assert.deepEqual(plan.removeFromYoutube, []);
	});

	it("drops the reverse half of the plan for a one-way pair", () => {
		const plan = planSync({
			previousLinks: [],
			spotifyTracks: [s("s1")],
			youtubeTracks: [y("v1")],
			direction: DIRECTION.TO_YOUTUBE,
		});
		assert.deepEqual(ids(plan.addToYoutube), ["s1"]);
		assert.deepEqual(plan.addToSpotify, []);
	});

	it("re-queues a track whose linked counterpart vanished", () => {
		const plan = planSync({
			previousLinks: [{ spotifyId: "s1", youtubeId: "v1" }],
			spotifyTracks: [s("s1")],
			youtubeTracks: [],
			propagateDeletes: false,
		});
		assert.deepEqual(ids(plan.addToYoutube), ["s1"]);
	});
});

describe("checkDeleteSafety", () => {
	it("blocks a mass deletion that looks like a truncated read", () => {
		const plan = { removeFromYoutube: Array.from({ length: 40 }, (_, i) => y(`v${i}`)), removeFromSpotify: [] };
		const verdict = checkDeleteSafety(plan, 100);
		assert.equal(verdict.allowed, false);
		assert.equal(verdict.ceiling, 25);
	});

	it("always allows a handful of deletions on a small playlist", () => {
		const plan = { removeFromYoutube: [y("v1"), y("v2")], removeFromSpotify: [] };
		assert.equal(checkDeleteSafety(plan, 4).allowed, true);
	});
});

describe("youtube playlist id handling", () => {
	it("unwraps the YouTube Music 'VL' browse prefix", async () => {
		const { extractYoutubePlaylistId } = await import("../src/config.js");
		assert.equal(extractYoutubePlaylistId("VLPLabc123def456"), "PLabc123def456");
	});

	it("pulls list= out of a URL and ignores other params", async () => {
		const { extractYoutubePlaylistId } = await import("../src/config.js");
		assert.equal(
			extractYoutubePlaylistId("https://music.youtube.com/playlist?list=PLreal1234567&si=xyz"),
			"PLreal1234567",
		);
	});
});
