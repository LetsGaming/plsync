import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { browserCommand } from "../src/auth/loopback.js";

/**
 * Regression: on Windows the opener used `cmd /c start`, and cmd treats "&" as
 * a command separator. OAuth URLs were truncated at the first query parameter,
 * so Google rejected the request with "Required parameter is missing:
 * response_type". No launcher may hand the URL to a shell.
 */
const OAUTH_URL =
	"https://accounts.google.com/o/oauth2/v2/auth?client_id=abc.apps.googleusercontent.com" +
	"&response_type=code&redirect_uri=http%3A%2F%2F127.0.0.1%3A8889%2Fcallback&access_type=offline";

describe("browserCommand", () => {
	for (const platform of ["win32", "darwin", "linux"]) {
		it(`passes the whole URL through intact on ${platform}`, () => {
			const { args } = browserCommand(platform, OAUTH_URL);
			assert.ok(args.includes(OAUTH_URL), "the URL must be a single unmodified argument");
		});

		it(`does not route through a shell on ${platform}`, () => {
			const { command } = browserCommand(platform, OAUTH_URL);
			assert.ok(!["cmd", "cmd.exe", "sh", "bash", "powershell"].includes(command));
		});
	}

	it("keeps every query parameter, not just the first", () => {
		const { args } = browserCommand("win32", OAUTH_URL);
		const passed = args.find((arg) => arg.startsWith("https://"));
		assert.match(passed, /response_type=code/);
		assert.match(passed, /access_type=offline/);
		assert.equal(passed.split("&").length, 4);
	});
});

describe("explainAuthError", () => {
	it("turns access_denied into the actual remedy", async () => {
		const { explainAuthError } = await import("../src/auth/googleAuth.js");
		const message = explainAuthError("access_denied");
		assert.match(message, /auth\/audience/);
		assert.match(message, /Publish app/);
		assert.match(message, /7 days/);
	});

	it("passes unknown codes through rather than guessing", async () => {
		const { explainAuthError } = await import("../src/auth/googleAuth.js");
		assert.match(explainAuthError("weird_new_code"), /weird_new_code/);
	});
});

describe("upstream error reporting", () => {
	it("puts the API's own explanation in the message", async () => {
		const { describeError } = await import("../src/core/result.js");
		const rendered = describeError({
			code: "http",
			message: "GET /youtube/v3/playlistItems failed with 404: The playlist identified with the request's playlistId parameter cannot be found. (reason: playlistNotFound)",
			detail: null,
		});
		assert.match(rendered, /playlistNotFound/);
	});
});
