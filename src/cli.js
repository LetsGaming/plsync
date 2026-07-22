#!/usr/bin/env node
import { mkdir } from "node:fs/promises";
import { parseArgs } from "node:util";

import { createGoogleAuth } from "./auth/googleAuth.js";
import { createSpotifyAuth } from "./auth/spotifyAuth.js";
import { createTokenStore } from "./auth/tokenStore.js";
import { createResolverChain } from "./adapters/resolvers/index.js";
import { createSpotifyPlaylistAdapter } from "./adapters/spotifyPlaylist.js";
import { createSpotifyPublicAdapter } from "./adapters/spotifyPublicPlaylist.js";
import { createYoutubePlaylistAdapter } from "./adapters/youtubePlaylist.js";
import { extractSpotifyPlaylistId, loadConfig } from "./config.js";
import { EXIT_CODE, PLATFORM, SPOTIFY_SOURCE, STORE } from "./constants.js";
import { describeError } from "./core/result.js";
import { describeTrack } from "./core/track.js";
import { extractJsonIslands, parseEmbedPage } from "./adapters/spotifyPublicParse.js";
import { createAuthorizedClient } from "./infra/authorizedClient.js";
import { createHttpClient } from "./infra/httpClient.js";
import { createLogger } from "./infra/logger.js";
import { createQuotaLedger } from "./infra/quotaLedger.js";
import { createSyncService } from "./services/syncService.js";
import { createLinkStore } from "./stores/linkStore.js";
import { createSyncStateStore } from "./stores/syncStateStore.js";

/**
 * Composition root. This is the only file that knows how the pieces fit
 * together; everything else takes its collaborators as arguments.
 */

const USAGE = `plsync - two-way Spotify <-> YouTube Music playlist sync

Usage:
  plsync login spotify           authorise Spotify (PKCE, no client secret)
  plsync login youtube           authorise YouTube Data API
  plsync sync [options]          sync every configured pair
  plsync status                  show snapshot + cache stats
  plsync quota                   show today's YouTube budget
  plsync debug-embed <id>        dump what the public Spotify reader sees

Options:
  --pair <name>    only sync the named pair
  --dry-run        report the plan without writing anything
  --force          allow a delete batch larger than the safety ceiling
  --config <path>  config file (default: config.json)
  --log <level>    debug | info | warn | error | silent
`;

function buildContext(config, logger) {
	const http = createHttpClient({ logger });

	const spotifyAuth = createSpotifyAuth({
		clientId: config.spotify.clientId,
		redirectUri: config.spotify.redirectUri,
		tokenStore: createTokenStore({ dataDir: config.dataDir, platform: PLATFORM.SPOTIFY }),
		http,
		logger,
	});
	const googleAuth = createGoogleAuth({
		clientId: config.youtube.clientId,
		clientSecret: config.youtube.clientSecret,
		redirectUri: config.youtube.redirectUri,
		tokenStore: createTokenStore({ dataDir: config.dataDir, platform: PLATFORM.YOUTUBE }),
		http,
		logger,
	});

	const quota = createQuotaLedger({
		dataDir: config.dataDir,
		limits: { dailyUnits: config.youtube.dailyUnits, dailySearchCalls: config.youtube.dailySearchCalls },
	});

	// One registry decision: which Spotify reader this install uses.
	const spotify =
		config.spotify.source === SPOTIFY_SOURCE.PUBLIC
			? createSpotifyPublicAdapter({ http, logger })
			: createSpotifyPlaylistAdapter({
					client: createAuthorizedClient({ http, auth: spotifyAuth }),
					logger,
				});
	const youtube = createYoutubePlaylistAdapter({
		client: createAuthorizedClient({ http, auth: googleAuth }),
		quota,
		logger,
	});
	const resolver = createResolverChain({ order: config.resolvers, deps: { youtube }, logger });

	const linkStore = createLinkStore({ dataDir: config.dataDir });
	const stateStore = createSyncStateStore({ dataDir: config.dataDir });

	return { http, spotifyAuth, googleAuth, quota, spotify, youtube, resolver, linkStore, stateStore };
}

async function commandLogin(target, config, logger) {
	if (target === PLATFORM.SPOTIFY && config.spotify.source === SPOTIFY_SOURCE.PUBLIC) {
		logger.print('spotify.source is "public"; no Spotify login is needed or possible.');
		return EXIT_CODE.OK;
	}
	if (target !== PLATFORM.SPOTIFY && target !== PLATFORM.YOUTUBE) {
		logger.error(`Unknown login target "${target ?? ""}" (expected spotify or youtube)`);
		return EXIT_CODE.USAGE;
	}
	const context = buildContext(config, logger);
	const auth = target === PLATFORM.SPOTIFY ? context.spotifyAuth : context.googleAuth;
	const result = await auth.login();
	if (!result.ok) {
		logger.error(describeError(result.error));
		return EXIT_CODE.FAILURE;
	}
	logger.print(`Authorised ${target}. Tokens stored in ${config.dataDir}/${STORE.tokenFile(target)}`);
	return EXIT_CODE.OK;
}

async function commandSync(config, logger, options) {
	const context = buildContext(config, logger);
	await context.quota.load();
	await context.linkStore.load();
	await context.stateStore.load();

	const service = createSyncService({
		spotify: context.spotify,
		youtube: context.youtube,
		resolver: context.resolver,
		linkStore: context.linkStore,
		stateStore: context.stateStore,
		logger,
		matching: config.matching,
		safety: config.safety,
	});

	const selected = options.pair ? config.pairs.filter((pair) => pair.name === options.pair) : config.pairs;
	if (selected.length === 0) {
		logger.error(`No pair named "${options.pair}" in the config`);
		return EXIT_CODE.USAGE;
	}

	let exitCode = EXIT_CODE.OK;
	for (const pair of selected) {
		logger.print(`\n== ${pair.name} (${pair.direction})${options.dryRun ? " [dry run]" : ""}`);
		const result = await service.run(pair, { dryRun: options.dryRun, force: options.force });

		if (!result.ok) {
			logger.error(`${pair.name}: ${describeError(result.error)}`);
			exitCode = EXIT_CODE.FAILURE;
			continue;
		}
		printSummary(result.value, logger);
		if (result.value.partial) exitCode = Math.max(exitCode, EXIT_CODE.PARTIAL);
	}

	logger.print(`\nYouTube budget left today: ${JSON.stringify(context.quota.remaining())}`);
	return exitCode;
}

function printSummary(summary, logger) {
	const { read, planned, applied } = summary;
	const label = (side, count) => `${side.name ? `"${side.name}"` : side.id} (${count})`;
	logger.print(`   from spotify ${label(summary.source, read.spotify)}`);
	logger.print(`   to   youtube ${label(summary.target, read.youtube)}`);

	if (summary.dryRun) {
		for (const [label, items] of Object.entries(summary.plan)) {
			if (items.length === 0) continue;
			logger.print(`   ${label} (${items.length}):`);
			for (const item of items) logger.print(`     - ${item}`);
		}
		logger.print(`   already in sync / linked without writing: ${planned.seeded}`);
		return;
	}

	logger.print(
		`   added -> youtube ${applied.addToYoutube}/${planned.addToYoutube}, ` +
			`added -> spotify ${applied.addToSpotify}/${planned.addToSpotify}, ` +
			`removed <- youtube ${applied.removeFromYoutube}/${planned.removeFromYoutube}, ` +
			`removed <- spotify ${applied.removeFromSpotify}/${planned.removeFromSpotify}`,
	);
	for (const failure of summary.failures) {
		logger.print(`   ! ${failure.stage}: ${failure.track} (${failure.error})`);
	}
	if (summary.partial) {
		logger.print("   stopped early on quota; re-run after the reset to finish.");
	}
}

async function commandStatus(config, logger) {
	const context = buildContext(config, logger);
	await context.linkStore.load();
	await context.stateStore.load();
	await context.quota.load();

	logger.print(`data dir: ${config.dataDir}`);
	logger.print(`resolution cache: ${JSON.stringify(context.linkStore.stats())}`);
	for (const pair of config.pairs) {
		const state = context.stateStore.getPair(pair.name);
		const when = state.lastRunAt ? new Date(state.lastRunAt).toISOString() : "never";
		logger.print(`pair ${pair.name}: ${state.links.length} linked tracks, last run ${when}`);
	}
	logger.print(`quota: ${JSON.stringify(context.quota.snapshot())}`);
	return EXIT_CODE.OK;
}

/**
 * Diagnostic for when Spotify reshapes the embed page: shows what the parser
 * found so the shape can be fixed without guessing.
 */
async function commandDebugEmbed(playlistId, config, logger) {
	if (!playlistId) {
		logger.error("Usage: plsync debug-embed <playlist id or URL>");
		return EXIT_CODE.USAGE;
	}
	const id = extractSpotifyPlaylistId(playlistId);
	if (!id) {
		logger.error(`"${playlistId}" is not a Spotify playlist id or URL`);
		return EXIT_CODE.USAGE;
	}

	const http = createHttpClient({ logger });
	const adapter = createSpotifyPublicAdapter({ http, logger });

	const html = await adapter.fetchEmbedHtml(id);
	if (!html.ok) {
		logger.error(`Could not fetch the embed page: ${describeError(html.error)}`);
		return EXIT_CODE.FAILURE;
	}

	const islands = extractJsonIslands(html.value);
	logger.print(`html bytes: ${html.value.length}`);
	logger.print(`json islands: ${islands.length}`);

	const parsed = parseEmbedPage(html.value);
	if (!parsed.ok) {
		logger.print(`parse failed: ${describeError(parsed.error)}`);
		logger.print("top-level keys per island:");
		for (const island of islands) {
			logger.print(`  ${Object.keys(island ?? {}).join(", ")}`);
		}
		return EXIT_CODE.FAILURE;
	}

	logger.print(`playlist name: ${parsed.value.name ?? "unknown"}`);
	logger.print(`declared total: ${parsed.value.declaredTotal ?? "unknown"}`);
	logger.print(`tracks parsed: ${parsed.value.tracks.length}`);
	logger.print(`anonymous token: ${parsed.value.token ? "present" : "absent"}`);
	for (const track of parsed.value.tracks.slice(0, 5)) {
		logger.print(`  ${describeTrack(track)} [${track.durationMs ?? "?"}ms]`);
	}
	return EXIT_CODE.OK;
}

async function main(argv) {
	let parsed;
	try {
		parsed = parseArgs({
			args: argv,
			allowPositionals: true,
			options: {
				pair: { type: "string" },
				config: { type: "string" },
				log: { type: "string" },
				"dry-run": { type: "boolean", default: false },
				force: { type: "boolean", default: false },
				help: { type: "boolean", default: false, short: "h" },
			},
		});
	} catch (cause) {
		process.stderr.write(`${cause.message}\n\n${USAGE}`);
		return EXIT_CODE.USAGE;
	}

	const [command, target] = parsed.positionals;
	if (parsed.values.help || !command) {
		process.stdout.write(USAGE);
		return command ? EXIT_CODE.OK : EXIT_CODE.USAGE;
	}

	// Optional .env, so secrets need not live in the shell profile.
	try {
		process.loadEnvFile();
	} catch {
		// No .env file present: environment variables are expected to be set already.
	}

	const config = await loadConfig({ configPath: parsed.values.config });
	if (!config.ok) {
		process.stderr.write(`${describeError(config.error)}\n`);
		return EXIT_CODE.USAGE;
	}

	const logger = createLogger({ level: parsed.values.log ?? config.value.logLevel });
	await mkdir(config.value.dataDir, { recursive: true, mode: STORE.DIR_MODE });

	switch (command) {
		case "login":
			return commandLogin(target, config.value, logger);
		case "sync":
			return commandSync(config.value, logger, {
				pair: parsed.values.pair,
				dryRun: parsed.values["dry-run"],
				force: parsed.values.force,
			});
		case "status":
			return commandStatus(config.value, logger);
		case "debug-embed":
			return commandDebugEmbed(target, config.value, logger);
		case "quota": {
			const quota = createQuotaLedger({
				dataDir: config.value.dataDir,
				limits: {
					dailyUnits: config.value.youtube.dailyUnits,
					dailySearchCalls: config.value.youtube.dailySearchCalls,
				},
			});
			await quota.load();
			logger.print(JSON.stringify(quota.snapshot(), null, 2));
			return EXIT_CODE.OK;
		}
		default:
			process.stderr.write(`Unknown command "${command}"\n\n${USAGE}`);
			return EXIT_CODE.USAGE;
	}
}

main(process.argv.slice(2))
	.then((code) => {
		process.exitCode = code;
	})
	.catch((cause) => {
		process.stderr.write(`Unhandled failure: ${cause?.stack ?? cause}\n`);
		process.exitCode = EXIT_CODE.FAILURE;
	});
