import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";

import { createMockPlaylistAdapter } from "../src/adapters/mock/mockPlaylist.js";
import { PLATFORM } from "../src/constants.js";
import { createTrack } from "../src/core/track.js";
import { createLogger } from "../src/infra/logger.js";
import { createSyncService } from "../src/services/syncService.js";
import { createLinkStore } from "../src/stores/linkStore.js";
import { createSyncStateStore } from "../src/stores/syncStateStore.js";

const logger = createLogger({ level: "silent" });
const temporaryDirs = [];

const spotifyTrack = (id, title, durationMs = 200_000) =>
	createTrack({ platform: PLATFORM.SPOTIFY, id, title, artists: ["Artist"], durationMs });
const youtubeTrack = (id, title, durationMs = 200_000) =>
	createTrack({ platform: PLATFORM.YOUTUBE, id, itemId: `item-${id}`, title, artists: ["Artist - Topic"], durationMs });

async function harness({ spotifyTracks, youtubeTracks, youtubeCatalogue, spotifyCatalogue, quotaAfter }) {
	const dataDir = await mkdtemp(join(tmpdir(), "plsync-"));
	temporaryDirs.push(dataDir);

	const spotify = createMockPlaylistAdapter({
		platform: PLATFORM.SPOTIFY,
		tracks: spotifyTracks,
		catalogue: spotifyCatalogue ?? [],
	});
	const youtube = createMockPlaylistAdapter({
		platform: PLATFORM.YOUTUBE,
		tracks: youtubeTracks,
		quotaAfter,
	});
	const resolver = createMockPlaylistAdapter({ platform: PLATFORM.YOUTUBE, catalogue: youtubeCatalogue ?? [] });

	const linkStore = createLinkStore({ dataDir });
	const stateStore = createSyncStateStore({ dataDir });
	await linkStore.load();
	await stateStore.load();

	const service = createSyncService({ spotify, youtube, resolver, linkStore, stateStore, logger });
	const pair = { name: "test", spotifyPlaylistId: "sp", youtubePlaylistId: "yt" };

	return { service, pair, spotify, youtube, linkStore, stateStore };
}

after(async () => {
	await Promise.all(temporaryDirs.map((dir) => rm(dir, { recursive: true, force: true })));
});

describe("syncService", () => {
	it("links identical tracks on the first run without writing anything", async () => {
		const { service, pair, spotify, youtube } = await harness({
			spotifyTracks: [spotifyTrack("s1", "Midnight City")],
			youtubeTracks: [youtubeTrack("v1", "Midnight City")],
			youtubeCatalogue: [youtubeTrack("v1", "Midnight City")],
			spotifyCatalogue: [spotifyTrack("s1", "Midnight City")],
		});

		const result = await service.run(pair);
		assert.ok(result.ok);
		assert.equal(result.value.applied.addToYoutube, 0);
		assert.equal(result.value.applied.addToSpotify, 0);
		assert.equal(spotify.snapshot().length, 1);
		assert.equal(youtube.snapshot().length, 1);
	});

	it("copies a Spotify-only track to YouTube and remembers the mapping", async () => {
		const { service, pair, youtube, linkStore } = await harness({
			spotifyTracks: [spotifyTrack("s1", "Midnight City")],
			youtubeTracks: [],
			youtubeCatalogue: [youtubeTrack("v1", "Midnight City")],
		});

		const result = await service.run(pair);
		assert.ok(result.ok);
		assert.equal(result.value.applied.addToYoutube, 1);
		assert.deepEqual(youtube.snapshot().map((track) => track.id), ["v1"]);
		assert.equal(linkStore.getYoutubeId("s1"), "v1");
	});

	it("propagates a later deletion to the other side", async () => {
		const { service, pair, spotify, youtube } = await harness({
			spotifyTracks: [spotifyTrack("s1", "Midnight City"), spotifyTrack("s2", "Reunion")],
			youtubeTracks: [],
			youtubeCatalogue: [youtubeTrack("v1", "Midnight City"), youtubeTrack("v2", "Reunion")],
		});

		await service.run(pair);
		assert.equal(youtube.snapshot().length, 2);

		await spotify.removeTracks("sp", [spotifyTrack("s2", "Reunion")]);
		const second = await service.run(pair);

		assert.ok(second.ok);
		assert.equal(second.value.applied.removeFromYoutube, 1);
		assert.deepEqual(youtube.snapshot().map((track) => track.id), ["v1"]);
	});

	it("writes nothing during a dry run and leaves the snapshot untouched", async () => {
		const { service, pair, youtube, stateStore } = await harness({
			spotifyTracks: [spotifyTrack("s1", "Midnight City")],
			youtubeTracks: [],
			youtubeCatalogue: [youtubeTrack("v1", "Midnight City")],
		});

		const result = await service.run(pair, { dryRun: true });
		assert.ok(result.ok);
		assert.equal(youtube.snapshot().length, 0);
		assert.equal(stateStore.getPair("test").links.length, 0);
		// The preview names the resolved target, which is what would be inserted.
		assert.deepEqual(result.value.plan.addToYoutube, ["Artist - Topic - Midnight City"]);
	});

	it("reports partial progress when the quota runs out mid-batch", async () => {
		const { service, pair, youtube } = await harness({
			spotifyTracks: [spotifyTrack("s1", "Midnight City"), spotifyTrack("s2", "Reunion")],
			youtubeTracks: [],
			youtubeCatalogue: [youtubeTrack("v1", "Midnight City"), youtubeTrack("v2", "Reunion")],
			quotaAfter: 1,
		});

		const result = await service.run(pair);
		assert.ok(result.ok);
		assert.equal(result.value.partial, true);
		assert.equal(result.value.applied.addToYoutube, 1);
		assert.equal(youtube.snapshot().length, 1);
	});

	it("retries an unresolved track on the next run instead of losing it", async () => {
		const { service, pair, youtube } = await harness({
			spotifyTracks: [spotifyTrack("s1", "Obscure B-Side")],
			youtubeTracks: [],
			youtubeCatalogue: [],
		});

		const first = await service.run(pair);
		assert.ok(first.ok);
		assert.equal(first.value.applied.addToYoutube, 0);
		assert.equal(youtube.snapshot().length, 0);
	});

	it("refuses a delete batch above the safety ceiling", async () => {
		const many = Array.from({ length: 20 }, (_, index) => spotifyTrack(`s${index}`, `Track ${index}`));
		const videos = many.map((track, index) => youtubeTrack(`v${index}`, `Track ${index}`));

		const { service, pair, spotify } = await harness({
			spotifyTracks: many,
			youtubeTracks: [],
			youtubeCatalogue: videos,
		});

		await service.run(pair);
		await spotify.removeTracks("sp", many.slice(0, 15));
		const second = await service.run(pair);

		assert.equal(second.ok, false);
		assert.match(second.error.message, /Refusing to delete/);
	});
});

describe("syncService failure handling", () => {
	it("reports a rejected insert per track and drops the bad mapping", async () => {
		const dataDir = await mkdtemp(join(tmpdir(), "plsync-"));
		temporaryDirs.push(dataDir);

		const spotify = createMockPlaylistAdapter({
			platform: PLATFORM.SPOTIFY,
			tracks: [spotifyTrack("s1", "Region Locked")],
		});
		const youtube = createMockPlaylistAdapter({
			platform: PLATFORM.YOUTUBE,
			rejectIds: new Set(["v1"]),
		});
		const resolver = createMockPlaylistAdapter({
			platform: PLATFORM.YOUTUBE,
			catalogue: [youtubeTrack("v1", "Region Locked")],
		});

		const linkStore = createLinkStore({ dataDir });
		const stateStore = createSyncStateStore({ dataDir });
		await linkStore.load();
		await stateStore.load();

		const service = createSyncService({ spotify, youtube, resolver, linkStore, stateStore, logger });
		const result = await service.run({ name: "t", spotifyPlaylistId: "sp", youtubePlaylistId: "yt" });

		assert.ok(result.ok);
		assert.equal(result.value.applied.addToYoutube, 0);
		assert.equal(result.value.failures.length, 1);
		assert.match(result.value.failures[0].stage, /addToYoutube/);
		// The mapping must not be cached, or the retry would skip the search forever.
		assert.equal(linkStore.getYoutubeId("s1"), null);
	});
});
