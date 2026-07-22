import { ERROR_CODE, PLATFORM, SPOTIFY } from "../constants.js";
import { fail, ok } from "../core/result.js";
import { emptyWriteReport } from "./playlistPort.js";
import { parseEmbedPage } from "./spotifyPublicParse.js";

/**
 * Read-only Spotify adapter that needs no developer app and therefore no
 * Premium: it reads the public embed page any browser can load.
 *
 * Deliberately not a full PlaylistPort. Writes return a typed UNSUPPORTED
 * failure rather than throwing or silently succeeding, so a misconfigured
 * two-way pair fails loudly instead of half-syncing.
 *
 * @implements {import("./playlistPort.js").PlaylistPort}
 */

const EMBED_URL = (playlistId) => `https://open.spotify.com/embed/playlist/${encodeURIComponent(playlistId)}`;
/** A browser UA; the embed page serves a different, JS-only shell to unknown clients. */
const BROWSER_HEADERS = Object.freeze({
	"user-agent":
		"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
	"accept-language": "en",
	accept: "text/html,application/xhtml+xml",
});

/**
 * @param {{ http: import("../infra/httpClient.js").HttpClient,
 *           logger: import("../infra/logger.js").Logger }} deps
 */
export function createSpotifyPublicAdapter({ http, logger }) {
	/** Fetches the embed page as raw HTML; the shared client returns text when it is not JSON. */
	async function fetchEmbedHtml(playlistId) {
		const response = await http.request(EMBED_URL(playlistId), { headers: BROWSER_HEADERS });
		if (!response.ok) return response;
		if (typeof response.value !== "string") {
			return fail(ERROR_CODE.PARSE, "Embed endpoint returned an unexpected content type");
		}
		return ok(response.value);
	}

	/**
	 * The embed island is capped, so long playlists need the anonymous token the
	 * same page hands out. Endpoint naming moved in February 2026, hence both.
	 */
	async function fetchRemainingTracks(playlistId, token, offset) {
		const collected = [];
		for (const path of ["items", "tracks"]) {
			let url = `${SPOTIFY.API_BASE}/playlists/${encodeURIComponent(playlistId)}/${path}?limit=${SPOTIFY.PAGE_SIZE}&offset=${offset}`;
			let worked = false;

			while (url) {
				const page = await http.request(url, { headers: { authorization: `Bearer ${token}` } });
				if (!page.ok) break;
				worked = true;
				for (const entry of page.value.items ?? []) {
					const raw = entry.item ?? entry.track;
					if (raw?.uri) collected.push(raw);
				}
				url = page.value.next ?? null;
			}
			if (worked) return ok(collected);
		}
		return fail(ERROR_CODE.UNSUPPORTED, "Anonymous token was rejected for pagination");
	}

	async function listTracks(playlistId) {
		const html = await fetchEmbedHtml(playlistId);
		if (!html.ok) return html;

		const parsed = parseEmbedPage(html.value);
		if (!parsed.ok) return parsed;

		const { tracks, token, declaredTotal } = parsed.value;

		// Silent truncation is the dangerous failure here: a short read looks
		// exactly like a mass deletion to the planner.
		if (declaredTotal !== null && tracks.length < declaredTotal) {
			if (!token) {
				return fail(
					ERROR_CODE.PARSE,
					`Embed page returned ${tracks.length} of ${declaredTotal} tracks and carried no token to fetch the rest. ` +
						"Refusing to sync a partial playlist.",
				);
			}
			logger.info("embed truncated, paginating with anonymous token", {
				have: tracks.length,
				total: declaredTotal,
			});
			const rest = await fetchRemainingTracks(playlistId, token.token, tracks.length);
			if (!rest.ok) {
				return fail(
					ERROR_CODE.PARSE,
					`Only ${tracks.length} of ${declaredTotal} tracks are reachable without an API app. ` +
						"Refusing to sync a partial playlist.",
					rest.error,
				);
			}
			const { toTrack } = await import("./spotifyPublicParse.js");
			tracks.push(...rest.value.map(toTrack).filter(Boolean));
		}

		logger.debug("spotify public read", { playlistId, count: tracks.length });
		return ok(tracks);
	}

	/** Names the playlist so a misconfigured source shows up in the run output. */
	async function describePlaylist(playlistId) {
		const html = await fetchEmbedHtml(playlistId);
		if (!html.ok) return html;
		const parsed = parseEmbedPage(html.value);
		if (!parsed.ok) return parsed;
		return ok({ id: playlistId, name: parsed.value.name, trackCount: parsed.value.tracks.length });
	}

	const readOnly = (action) =>
		Promise.resolve(
			ok({
				...emptyWriteReport(),
				stopped: true,
				failed: [
					{
						track: null,
						error: {
							code: ERROR_CODE.UNSUPPORTED,
							message: `Cannot ${action} on Spotify without a developer app. Use direction "to-youtube".`,
						},
					},
				],
			}),
		);

	return {
		platform: PLATFORM.SPOTIFY,
		name: "spotify-public",
		readOnly: true,
		listTracks,
		describePlaylist,
		addTracks: () => readOnly("add tracks"),
		removeTracks: () => readOnly("remove tracks"),
		/** No search without an app; the planner never needs it in to-youtube mode. */
		findCandidates: () =>
			Promise.resolve(fail(ERROR_CODE.UNSUPPORTED, "Spotify search needs a developer app")),
		fetchEmbedHtml,
	};
}
