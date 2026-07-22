import { ERROR_CODE } from "../../constants.js";
import { ok } from "../../core/result.js";
import { normalizeTitle } from "../../core/track.js";
import { emptyWriteReport } from "../playlistPort.js";

/**
 * In-memory PlaylistPort + ResolverPort. Ships beside the real adapters so the
 * sync logic can be exercised offline and so the contract suite has something
 * to compare the real implementations against.
 *
 * @implements {import("../playlistPort.js").PlaylistPort}
 */
export function createMockPlaylistAdapter({ platform, tracks = [], catalogue = [], rejectIds = new Set(), quotaAfter = Infinity }) {
	let items = [...tracks];
	let writes = 0;

	function listTracks() {
		return Promise.resolve(ok(items.map((track) => ({ ...track }))));
	}

	function addTracks(_playlistId, incoming) {
		const report = emptyWriteReport();
		for (const track of incoming) {
			if (writes >= quotaAfter) {
				report.stopped = true;
				report.failed.push({ track, error: { code: ERROR_CODE.QUOTA, message: "mock quota exhausted" } });
				break;
			}
			if (rejectIds.has(track.id)) {
				report.failed.push({ track, error: { code: ERROR_CODE.HTTP, message: "mock rejected" } });
				continue;
			}
			writes += 1;
			items.push({ ...track, itemId: `${platform}-item-${items.length + 1}` });
			report.applied.push(track);
		}
		return Promise.resolve(ok(report));
	}

	function removeTracks(_playlistId, outgoing) {
		const report = emptyWriteReport();
		const doomed = new Set(outgoing.map((track) => track.id));
		items = items.filter((track) => !doomed.has(track.id));
		report.applied.push(...outgoing);
		return Promise.resolve(ok(report));
	}

	/** Naive title containment: enough to drive the matcher deterministically. */
	function findCandidates(track) {
		const needle = normalizeTitle(track.title);
		return Promise.resolve(
			ok(catalogue.filter((candidate) => normalizeTitle(candidate.title).includes(needle))),
		);
	}

	return {
		platform,
		name: `mock-${platform}`,
		listTracks,
		addTracks,
		removeTracks,
		findCandidates,
		/** Test helper, not part of the port. */
		snapshot: () => items.map((track) => ({ ...track })),
	};
}
