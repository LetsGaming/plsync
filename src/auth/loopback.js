import { spawn } from "node:child_process";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";

import { ERROR_CODE } from "../constants.js";
import { fail, ok } from "../core/result.js";

/**
 * One-shot loopback listener for the OAuth redirect. Both providers only allow
 * plain HTTP on an explicit loopback literal (127.0.0.1), never on "localhost".
 */

const RESPONSE_HTML = (message) =>
	`<!doctype html><meta charset="utf-8"><title>playlist sync</title>` +
	`<body style="font:16px system-ui;padding:3rem"><p>${message}</p></body>`;

/**
 * @param {{ redirectUri: string, timeoutMs?: number }} options
 * @returns {Promise<import("../core/result.js").Result<URLSearchParams>>}
 */
export function awaitRedirect({ redirectUri, timeoutMs = 300_000 }) {
	const target = new URL(redirectUri);
	const port = Number(target.port);

	return new Promise((resolve) => {
		const server = createServer((request, response) => {
			const url = new URL(request.url ?? "/", `http://${target.host}`);
			if (url.pathname !== target.pathname) {
				response.writeHead(404).end();
				return;
			}
			const granted = url.searchParams.has("code");
			response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
			response.end(RESPONSE_HTML(granted ? "Authorised. You can close this tab." : "Authorisation failed."));
			server.close();
			resolve(ok(url.searchParams));
		});

		server.on("error", (cause) => resolve(fail(ERROR_CODE.NETWORK, `Cannot listen on ${redirectUri}`, cause)));
		server.listen(port, target.hostname);

		delay(timeoutMs).then(() => {
			if (server.listening) {
				server.close();
				resolve(fail(ERROR_CODE.TIMEOUT, "Timed out waiting for the browser redirect"));
			}
		});
	});
}

/**
 * Picks the browser-launch command for a platform. Pure, so the argument
 * handling can be regression-tested without spawning anything.
 *
 * Windows deliberately avoids `cmd /c start`: cmd treats `&` as a command
 * separator, so an OAuth URL gets truncated at the first query parameter and
 * the provider rejects the request for missing parameters. rundll32 receives
 * argv directly with no shell in between.
 *
 * @param {string} platform value of process.platform
 * @param {string} url
 * @returns {{ command: string, args: string[] }}
 */
export function browserCommand(platform, url) {
	if (platform === "darwin") return { command: "open", args: [url] };
	if (platform === "win32") return { command: "rundll32", args: ["url.dll,FileProtocolHandler", url] };
	return { command: "xdg-open", args: [url] };
}

/** Best-effort convenience; the URL is always printed as well. */
export function openBrowser(url) {
	const { command, args } = browserCommand(process.platform, url);
	try {
		spawn(command, args, { stdio: "ignore", detached: true }).unref();
	} catch {
		// Headless box or no desktop session: the printed URL is the fallback.
	}
}
