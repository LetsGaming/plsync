import {
	extractSpotifyPlaylistId,
	extractYoutubePlaylistId,
	spotifyPlaylistProblem,
	youtubePlaylistProblem,
} from "../config.js";
import { DIRECTION, SPOTIFY_SOURCE } from "../constants.js";
import { ok } from "../core/result.js";

/**
 * First-run flow for someone handed this tool preconfigured: two questions and
 * one Google consent screen. Everything requiring the Cloud Console was already
 * done by whoever packaged it, so their credentials ride along in config.json.
 */

const PAIR_NAME = "main";

/**
 * @param {object} deps
 * @param {{ ask: Function, askUntilValid: Function }} deps.prompt
 * @param {import("../infra/logger.js").Logger} deps.logger
 * @param {() => Promise<object|null>} deps.readConfigFile
 * @param {(value: object) => Promise<unknown>} deps.writeConfigFile
 * @param {() => Promise<import("../core/result.js").Result<unknown>>} deps.loginYoutube
 * @param {NodeJS.ProcessEnv} [deps.env]
 */
export function createSetupService({
	prompt,
	logger,
	readConfigFile,
	writeConfigFile,
	loginYoutube,
	env = process.env,
}) {
	async function run() {
		const existing = (await readConfigFile()) ?? {};
		const hasCredentials = Boolean(existing.youtube?.clientId || env.GOOGLE_CLIENT_ID);

		logger.print("\nplsync setup\n");

		// Without credentials this flow cannot help; say who to ask rather than
		// dumping a console walkthrough on someone who was handed a bundle.
		if (!hasCredentials) {
			logger.print(
				"No Google credentials in config.json or the environment.\n\n" +
					"If someone shared this tool with you, ask them for their config.json -\n" +
					"it already contains what you need. Setting up your own is in the README.\n",
			);
			return ok({ completed: false, reason: "missing-credentials" });
		}

		logger.print("Two questions, then one Google sign-in.\n");

		const spotifyAnswer = await prompt.askUntilValid(
			"Spotify playlist URL (the playlist has to be public):",
			spotifyPlaylistProblem,
			(problem) => logger.print(`  ${problem}\n`),
		);

		logger.print(
			"\nNext, the YouTube Music playlist to sync into. Create an empty one in\n" +
				"YouTube Music first, open it, and copy the URL from the address bar.\n",
		);
		const youtubeAnswer = await prompt.askUntilValid(
			"YouTube Music playlist URL:",
			youtubePlaylistProblem,
			(problem) => logger.print(`  ${problem}\n`),
		);

		// Store canonical ids, so a hand-edited config and a generated one look alike.
		const spotifyPlaylistId = extractSpotifyPlaylistId(spotifyAnswer);
		const youtubePlaylistId = extractYoutubePlaylistId(youtubeAnswer);

		await writeConfigFile({
			...existing,
			spotify: { source: SPOTIFY_SOURCE.PUBLIC, ...existing.spotify },
			pairs: [
				{
					name: PAIR_NAME,
					spotifyPlaylistId,
					youtubePlaylistId,
					direction: DIRECTION.TO_YOUTUBE,
					propagateDeletes: true,
				},
			],
		});
		logger.print("\nSaved config.json.\n");

		logger.print("Signing in to YouTube now - a browser tab will open.");
		logger.print("Google will warn that the app is unverified. That is expected for a");
		logger.print("personal tool: choose Advanced, then continue.\n");

		const login = await loginYoutube();
		if (!login.ok) return login;

		logger.print("\nDone. See what it would do before letting it write anything:");
		logger.print("  node src/cli.js sync --dry-run");
		logger.print("\nThen, once the track list looks right:");
		logger.print("  node src/cli.js sync\n");
		return ok({ completed: true, pair: PAIR_NAME, spotifyPlaylistId, youtubePlaylistId });
	}

	return { run };
}

export const __testing = { PAIR_NAME };
