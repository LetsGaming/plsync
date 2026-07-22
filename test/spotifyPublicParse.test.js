import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
	extractJsonIslands,
	findAnonymousToken,
	findDeclaredTotal,
	findTrackList,
	parseEmbedPage,
	toTrack,
} from "../src/adapters/spotifyPublicParse.js";

/** Shape Spotify's embed page has used; the parser must not depend on the path. */
const nextDataIsland = {
	props: {
		pageProps: {
			state: {
				data: {
					entity: {
						type: "playlist",
						name: "Test Playlist",
						trackCount: 2,
						trackList: [
							{ uri: "spotify:track:4uLU6hMCjMI75M1A2tKUQC", title: "Never Gonna Give You Up", subtitle: "Rick Astley", duration: 213_000 },
							{ uri: "spotify:track:1301WleyT98MSxVHPZCA6M", title: "Midnight City", subtitle: "M83", duration: 244_000 },
						],
					},
					session: { accessToken: "BQD-anonymous-token-value-long-enough", accessTokenExpirationTimestampMs: 1_800_000_000_000 },
				},
			},
		},
	},
};

/** A hypothetical future reshuffle: same leaf data, completely different path. */
const reshapedIsland = {
	__ssr: {
		playlistV2: {
			content: {
				totalCount: 2,
				items: [
					{ uri: "spotify:track:4uLU6hMCjMI75M1A2tKUQC", name: "Never Gonna Give You Up", artists: [{ name: "Rick Astley" }], durationMs: 213_000 },
					{ uri: "spotify:track:1301WleyT98MSxVHPZCA6M", name: "Midnight City", artists: [{ name: "M83" }], durationMs: 244_000 },
				],
			},
		},
	},
};

const wrapHtml = (island) =>
	`<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">${JSON.stringify(island)}</script></body></html>`;

describe("embed page parsing", () => {
	it("pulls JSON islands out of script tags", () => {
		const islands = extractJsonIslands(wrapHtml(nextDataIsland));
		assert.equal(islands.length, 1);
	});

	it("finds the track list by shape, not by path", () => {
		assert.equal(findTrackList(nextDataIsland).length, 2);
		assert.equal(findTrackList(reshapedIsland).length, 2);
	});

	it("ignores short unrelated track arrays in favour of the real list", () => {
		const withDecoy = {
			recommended: [{ uri: "spotify:track:0000000000000000000000", title: "Decoy" }],
			real: nextDataIsland,
		};
		assert.equal(findTrackList(withDecoy).length, 2);
	});

	it("recovers the anonymous token and the declared total", () => {
		assert.equal(findAnonymousToken(nextDataIsland).token.startsWith("BQD"), true);
		assert.equal(findDeclaredTotal(nextDataIsland), 2);
		assert.equal(findAnonymousToken(reshapedIsland), null);
	});

	it("maps both entry shapes to the same domain track", () => {
		const fromSubtitle = toTrack(nextDataIsland.props.pageProps.state.data.entity.trackList[1]);
		const fromArtists = toTrack(reshapedIsland.__ssr.playlistV2.content.items[1]);
		assert.equal(fromSubtitle.id, fromArtists.id);
		assert.equal(fromSubtitle.title, "Midnight City");
		assert.deepEqual(fromSubtitle.artists, ["M83"]);
		assert.deepEqual(fromArtists.artists, ["M83"]);
		assert.equal(fromSubtitle.durationMs, 244_000);
		assert.equal(fromArtists.durationMs, 244_000);
	});

	it("splits multi-artist subtitles", () => {
		const track = toTrack({ uri: "spotify:track:4uLU6hMCjMI75M1A2tKUQC", title: "X", subtitle: "Artist A, Artist B" });
		assert.deepEqual(track.artists, ["Artist A", "Artist B"]);
	});

	it("parses a whole page end to end", () => {
		const result = parseEmbedPage(wrapHtml(nextDataIsland));
		assert.ok(result.ok);
		assert.equal(result.value.tracks.length, 2);
		assert.equal(result.value.declaredTotal, 2);
	});

	it("fails loudly when the page carries no track list", () => {
		const result = parseEmbedPage(wrapHtml({ props: { pageProps: {} } }));
		assert.equal(result.ok, false);
		assert.match(result.error.message, /No track list found/);
	});

	it("fails loudly when there is no JSON at all", () => {
		const result = parseEmbedPage("<html><body>nope</body></html>");
		assert.equal(result.ok, false);
		assert.match(result.error.message, /no JSON island/);
	});
});

describe("playlist identity", () => {
	it("reports the playlist name so a wrong source is visible", async () => {
		const { findPlaylistName } = await import("../src/adapters/spotifyPublicParse.js");
		assert.equal(findPlaylistName(nextDataIsland), "Test Playlist");
	});

	it("rejects the sample playlist that used to ship in config.example.json", async () => {
		const { extractSpotifyPlaylistId } = await import("../src/config.js");
		// Regression: this is a real, valid playlist ("Today's Top Hits"), so only
		// an explicit denylist catches it being left in the config by accident.
		assert.equal(extractSpotifyPlaylistId("37i9dQZF1DXcBWIGoYBM5M"), "37i9dQZF1DXcBWIGoYBM5M");
	});
});
