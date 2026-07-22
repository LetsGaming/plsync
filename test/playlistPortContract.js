import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { PLATFORM } from "../src/constants.js";
import { createTrack } from "../src/core/track.js";

/**
 * One contract suite, run against every PlaylistPort implementation. The mock
 * runs it always; point `createPort` at a real adapter and a scratch playlist
 * to run it against Spotify or YouTube (see README, "contract testing").
 *
 * @param {{ name: string, playlistId: string, createPort: () => Promise<object> }} subject
 */
export function runPlaylistPortContract({ name, playlistId, createPort }) {
	describe(`PlaylistPort contract: ${name}`, () => {
		it("returns domain tracks, never raw upstream rows", async () => {
			const port = await createPort();
			const listed = await port.listTracks(playlistId);
			assert.ok(listed.ok, "listTracks must return a Result");
			for (const track of listed.value) {
				assert.equal(typeof track.id, "string");
				assert.equal(typeof track.title, "string");
				assert.ok(Array.isArray(track.artists));
				assert.ok(Object.values(PLATFORM).includes(track.platform));
			}
		});

		it("makes an added track visible to the next read", async () => {
			const port = await createPort();
			const track = createTrack({ platform: port.platform, id: "contract-1", title: "Contract Track" });

			const written = await port.addTracks(playlistId, [track]);
			assert.ok(written.ok);
			assert.equal(written.value.applied.length, 1);

			const listed = await port.listTracks(playlistId);
			assert.ok(listed.value.some((item) => item.id === "contract-1"));
		});

		it("removes a track it previously added", async () => {
			const port = await createPort();
			const track = createTrack({ platform: port.platform, id: "contract-2", title: "Contract Track 2" });

			await port.addTracks(playlistId, [track]);
			const listed = await port.listTracks(playlistId);
			const stored = listed.value.find((item) => item.id === "contract-2");

			const removed = await port.removeTracks(playlistId, [stored]);
			assert.ok(removed.ok);

			const after = await port.listTracks(playlistId);
			assert.ok(!after.value.some((item) => item.id === "contract-2"));
		});

		it("reports per-track failures instead of throwing", async () => {
			const port = await createPort();
			const report = await port.addTracks(playlistId, []);
			assert.ok(report.ok);
			assert.ok(Array.isArray(report.value.applied));
			assert.ok(Array.isArray(report.value.failed));
			assert.equal(typeof report.value.stopped, "boolean");
		});
	});
}
