import { PLATFORM, SPOTIFY } from "../constants.js";
import { ok } from "../core/result.js";
import { buildSearchQuery, createTrack } from "../core/track.js";
import { emptyWriteReport } from "./playlistPort.js";

/**
 * Spotify Web API adapter. Everything used here is available to free accounts;
 * Premium only gates playback endpoints, which this tool never touches.
 *
 * @implements {import("./playlistPort.js").PlaylistPort}
 * @implements {import("./playlistPort.js").ResolverPort}
 */

const TRACK_FIELDS =
	"items(track(id,name,duration_ms,is_local,type,external_ids(isrc),album(name),artists(name))),next";

/** Raw playlist item -> domain track. Pure, so it is testable without network. */
function toTrack(raw) {
	const track = raw?.track;
	// Local files and podcast episodes have no cross-platform identity.
	if (!track || track.is_local || track.type !== "track" || !track.id) return null;
	return createTrack({
		platform: PLATFORM.SPOTIFY,
		id: track.id,
		title: track.name,
		artists: (track.artists ?? []).map((artist) => artist.name),
		durationMs: track.duration_ms ?? null,
		album: track.album?.name ?? null,
		isrc: track.external_ids?.isrc ?? null,
	});
}

const toUri = (track) => `spotify:track:${track.id}`;

function chunk(items, size) {
	const out = [];
	for (let index = 0; index < items.length; index += size) out.push(items.slice(index, index + size));
	return out;
}

/**
 * @param {{ client: { request: Function }, logger: import("../infra/logger.js").Logger }} deps
 */
export function createSpotifyPlaylistAdapter({ client, logger }) {
	async function listTracks(playlistId) {
		const tracks = [];
		let url =
			`${SPOTIFY.API_BASE}/playlists/${encodeURIComponent(playlistId)}/tracks` +
			`?limit=${SPOTIFY.PAGE_SIZE}&fields=${encodeURIComponent(TRACK_FIELDS)}`;

		while (url) {
			const page = await client.request(url);
			if (!page.ok) return page;
			for (const item of page.value.items ?? []) {
				const track = toTrack(item);
				if (track) tracks.push(track);
			}
			url = page.value.next ?? null;
		}
		logger.debug("spotify playlist read", { playlistId, count: tracks.length });
		return ok(tracks);
	}

	async function addTracks(playlistId, tracks) {
		const report = emptyWriteReport();
		for (const batch of chunk(tracks, SPOTIFY.WRITE_CHUNK_SIZE)) {
			const response = await client.request(
				`${SPOTIFY.API_BASE}/playlists/${encodeURIComponent(playlistId)}/tracks`,
				{ method: "POST", json: { uris: batch.map(toUri) } },
			);
			if (response.ok) {
				report.applied.push(...batch);
			} else {
				report.failed.push(...batch.map((track) => ({ track, error: response.error })));
			}
		}
		return ok(report);
	}

	async function removeTracks(playlistId, tracks) {
		const report = emptyWriteReport();
		for (const batch of chunk(tracks, SPOTIFY.WRITE_CHUNK_SIZE)) {
			const response = await client.request(
				`${SPOTIFY.API_BASE}/playlists/${encodeURIComponent(playlistId)}/tracks`,
				{ method: "DELETE", json: { tracks: batch.map((track) => ({ uri: toUri(track) })) } },
			);
			if (response.ok) {
				report.applied.push(...batch);
			} else {
				report.failed.push(...batch.map((track) => ({ track, error: response.error })));
			}
		}
		return ok(report);
	}

	/** Field-scoped query first; a bare query is the fallback for odd metadata. */
	async function findCandidates(track) {
		const queries = [
			`track:${track.title} artist:${track.artists[0] ?? ""}`.trim(),
			buildSearchQuery(track),
		];

		for (const query of queries) {
			const url =
				`${SPOTIFY.API_BASE}/search?type=track&limit=${SPOTIFY.SEARCH_LIMIT}` +
				`&q=${encodeURIComponent(query)}`;
			const response = await client.request(url);
			if (!response.ok) return response;

			const candidates = (response.value.tracks?.items ?? [])
				.map((item) => toTrack({ track: item }))
				.filter(Boolean);
			if (candidates.length > 0) return ok(candidates);
		}
		return ok([]);
	}

	return {
		platform: PLATFORM.SPOTIFY,
		name: "spotify-search",
		listTracks,
		addTracks,
		removeTracks,
		findCandidates,
	};
}

export const __testing = { toTrack };
