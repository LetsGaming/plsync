import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { buildSharedConfig, findForbidden } from "../src/services/shareService.js";

const mine = {
	dataDir: "./data",
	spotify: { source: "public", clientId: "my-spotify-app" },
	youtube: { clientId: "google-id", clientSecret: "google-secret", dailyUnits: 10000 },
	matching: { minScore: 0.7 },
	pairs: [{ name: "main", spotifyPlaylistId: "15QDjesDkcrX4Npdc6e7s2", youtubePlaylistId: "PLNrpNY4-ffUM" }],
	notes: "something personal I added later",
};

describe("share bundle", () => {
	const credentials = { clientId: "google-id", clientSecret: "google-secret" };

	it("carries the Google credentials, which is the point", () => {
		const shared = buildSharedConfig(mine, { credentials });
		assert.equal(shared.youtube.clientId, "google-id");
		assert.equal(shared.youtube.clientSecret, "google-secret");
	});

	it("takes credentials as resolved, so .env-only setups still bundle correctly", () => {
		// Regression: reading them out of the raw file shipped an empty client id
		// whenever they lived in .env instead of config.json.
		const shared = buildSharedConfig({ pairs: [] }, { credentials });
		assert.equal(shared.youtube.clientId, "google-id");
		assert.equal(shared.youtube.clientSecret, "google-secret");
	});

	it("replaces my playlists with placeholders", () => {
		const shared = buildSharedConfig(mine, { credentials });
		assert.equal(shared.pairs.length, 1);
		assert.match(shared.pairs[0].spotifyPlaylistId, /PASTE_YOUR/);
		assert.match(shared.pairs[0].youtubePlaylistId, /PASTE_YOUR/);
	});

	it("emits an allowlisted shape, so later additions cannot leak by default", () => {
		const shared = buildSharedConfig(mine, { credentials });
		assert.deepEqual(Object.keys(shared).sort(), [
			"dataDir",
			"logLevel",
			"matching",
			"pairs",
			"resolvers",
			"safety",
			"spotify",
			"youtube",
		]);
		assert.equal(shared.notes, undefined);
		assert.equal(shared.spotify.clientId, undefined);
	});

	it("applies a lower per-copy quota budget when asked", () => {
		assert.equal(buildSharedConfig(mine, { credentials, dailyUnits: 2000 }).youtube.dailyUnits, 2000);
	});

	it("catches the files that must never travel", () => {
		assert.deepEqual(
			findForbidden([
				"src/cli.js",
				"data/tokens.youtube.json",
				".env",
				"README.md",
				"data/links.json",
			]),
			["data/tokens.youtube.json", ".env", "data/links.json"],
		);
	});
});
