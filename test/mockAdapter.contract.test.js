import { createMockPlaylistAdapter } from "../src/adapters/mock/mockPlaylist.js";
import { PLATFORM } from "../src/constants.js";
import { createTrack } from "../src/core/track.js";
import { runPlaylistPortContract } from "./playlistPortContract.js";

runPlaylistPortContract({
	name: "mock",
	playlistId: "mock-playlist",
	createPort: async () =>
		createMockPlaylistAdapter({
			platform: PLATFORM.SPOTIFY,
			tracks: [createTrack({ platform: PLATFORM.SPOTIFY, id: "seed", title: "Seed Track", artists: ["A"] })],
		}),
});
