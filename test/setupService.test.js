import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { createLogger } from "../src/infra/logger.js";
import { ok } from "../src/core/result.js";
import { createSetupService } from "../src/services/setupService.js";

const silent = createLogger({ level: "silent", stream: { write() {} } });

/** Feeds canned answers so the flow can be exercised without a terminal. */
function scriptedPrompt(answers) {
	const queue = [...answers];
	const rejected = [];
	return {
		prompt: {
			ask: async () => queue.shift() ?? "",
			async askUntilValid(_question, problemOf, onProblem) {
				for (;;) {
					const answer = queue.shift() ?? "";
					const problem = problemOf(answer);
					if (!problem) return answer;
					rejected.push(answer);
					onProblem(problem);
				}
			},
		},
		rejected,
	};
}

function harness({ answers, existing = { youtube: { clientId: "abc", clientSecret: "shh" } } }) {
	const written = [];
	const logins = [];
	const { prompt, rejected } = scriptedPrompt(answers);
	const service = createSetupService({
		prompt,
		logger: { ...silent, print() {} },
		readConfigFile: async () => existing,
		writeConfigFile: async (value) => written.push(value),
		loginYoutube: async () => {
			logins.push(true);
			return ok(undefined);
		},
		env: {},
	});
	return { service, written, logins, rejected };
}

describe("setup wizard", () => {
	it("writes a one-pair to-youtube config and signs in", async () => {
		const { service, written, logins } = harness({
			answers: [
				"https://open.spotify.com/playlist/15QDjesDkcrX4Npdc6e7s2",
				"https://music.youtube.com/playlist?list=PLNrpNY4-ffUM",
			],
		});

		const result = await service.run();
		assert.ok(result.ok);
		assert.equal(result.value.completed, true);
		assert.equal(written.length, 1);
		assert.equal(written[0].pairs.length, 1);
		assert.equal(written[0].pairs[0].spotifyPlaylistId, "15QDjesDkcrX4Npdc6e7s2");
		assert.equal(written[0].pairs[0].youtubePlaylistId, "PLNrpNY4-ffUM");
		assert.equal(written[0].pairs[0].direction, "to-youtube");
		assert.equal(written[0].spotify.source, "public");
		assert.equal(logins.length, 1);
	});

	it("keeps asking until the answers are usable", async () => {
		const { service, rejected } = harness({
			answers: [
				"not a playlist",
				"https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M", // the sample playlist
				"https://open.spotify.com/playlist/15QDjesDkcrX4Npdc6e7s2",
				"LM", // Liked Music is not writable
				"https://music.youtube.com/playlist?list=PLNrpNY4-ffUM",
			],
		});

		const result = await service.run();
		assert.ok(result.ok);
		assert.deepEqual(rejected, [
			"not a playlist",
			"https://open.spotify.com/playlist/37i9dQZF1DXcBWIGoYBM5M",
			"LM",
		]);
	});

	it("stops early and says who to ask when credentials are missing", async () => {
		const { service, written, logins } = harness({ answers: [], existing: {} });

		const result = await service.run();
		assert.ok(result.ok);
		assert.equal(result.value.completed, false);
		assert.equal(result.value.reason, "missing-credentials");
		assert.equal(written.length, 0);
		assert.equal(logins.length, 0);
	});
});
