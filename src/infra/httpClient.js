import { setTimeout as delay } from "node:timers/promises";

import { ERROR_CODE, HTTP } from "../constants.js";
import { fail, fromException, ok } from "../core/result.js";

/**
 * The one resilient client every adapter goes through: bounded by a deadline,
 * backing off on 429/5xx, and returning typed failures instead of throwing.
 */

/** @param {Response} response @returns {number|null} */
function retryAfterMs(response) {
	const header = response.headers.get("retry-after");
	if (!header) return null;
	const seconds = Number(header);
	if (Number.isFinite(seconds)) return Math.min(seconds * 1000, HTTP.RETRY_AFTER_CAP_MS);
	const date = Date.parse(header);
	return Number.isNaN(date) ? null : Math.min(Math.max(date - Date.now(), 0), HTTP.RETRY_AFTER_CAP_MS);
}

/** Full jitter, so parallel runs do not synchronise their retries. */
function backoffMs(attempt) {
	const window = Math.min(HTTP.BACKOFF_BASE_MS * 2 ** attempt, HTTP.BACKOFF_MAX_MS);
	return Math.round(Math.random() * window);
}

/** Google reports quota exhaustion as a 403 with a specific reason string. */
function isQuotaExhausted(status, body) {
	if (status !== HTTP.STATUS.FORBIDDEN || typeof body !== "object" || body === null) return false;
	const reasons = body?.error?.errors?.map((entry) => entry.reason) ?? [];
	return reasons.includes("quotaExceeded") || reasons.includes("rateLimitExceeded");
}

/** @param {number} status @param {unknown} body @returns {string} */
function classify(status, body) {
	if (status === HTTP.STATUS.UNAUTHORIZED) return ERROR_CODE.AUTH;
	if (isQuotaExhausted(status, body)) return ERROR_CODE.QUOTA;
	if (status === HTTP.STATUS.TOO_MANY_REQUESTS) return ERROR_CODE.RATE_LIMIT;
	if (status === HTTP.STATUS.NOT_FOUND) return ERROR_CODE.NOT_FOUND;
	return ERROR_CODE.HTTP;
}

/**
 * @param {{ logger: import("./logger.js").Logger, timeoutMs?: number, maxRetries?: number }} deps
 */
export function createHttpClient({ logger, timeoutMs = HTTP.TIMEOUT_MS, maxRetries = HTTP.MAX_RETRIES }) {
	/**
	 * @param {string} url
	 * @param {object} [options]
	 * @param {string} [options.method]
	 * @param {Record<string,string>} [options.headers]
	 * @param {unknown} [options.json]        serialised as a JSON body
	 * @param {URLSearchParams} [options.form] serialised as form-urlencoded
	 * @param {boolean} [options.idempotent]  allow retrying 5xx; writes stay off by default
	 * @returns {Promise<import("../core/result.js").Result<unknown>>}
	 */
	async function request(url, options = {}) {
		const { method = "GET", headers = {}, json, form, idempotent = method === "GET" } = options;

		const init = { method, headers: { accept: "application/json", ...headers } };
		if (json !== undefined) {
			init.headers["content-type"] = "application/json";
			init.body = JSON.stringify(json);
		} else if (form !== undefined) {
			init.headers["content-type"] = "application/x-www-form-urlencoded";
			init.body = form.toString();
		}

		for (let attempt = 0; ; attempt += 1) {
			let response;
			try {
				response = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
			} catch (cause) {
				if (attempt >= maxRetries) return fromException(cause);
				await delay(backoffMs(attempt));
				continue;
			}

			const text = await response.text();
			const body = text === "" ? null : safeParse(text);

			if (response.ok) return ok(body);

			const code = classify(response.status, body);
			const retryable =
				code === ERROR_CODE.RATE_LIMIT ||
				(idempotent && response.status >= HTTP.STATUS.SERVER_ERROR_MIN);

			if (retryable && attempt < maxRetries) {
				const wait = retryAfterMs(response) ?? backoffMs(attempt);
				logger.debug("retrying request", { url, status: response.status, attempt, waitMs: wait });
				await delay(wait);
				continue;
			}

			const explanation = upstreamMessage(body ?? text);
			return fail(
				code,
				`${method} ${new URL(url).pathname} failed with ${response.status}` +
					(explanation ? `: ${explanation}` : ""),
				body ?? text,
			);
		}
	}

	return { request };
}

/**
 * Google and Spotify both nest the useful part of an error in the body. Pull it
 * out so the top-level message says what is actually wrong.
 *
 * @param {unknown} body @returns {string|null}
 */
function upstreamMessage(body) {
	if (typeof body === "string") return body.trim().slice(0, 300) || null;
	if (body === null || typeof body !== "object") return null;

	const error = body.error;
	if (typeof error === "string") return error;
	if (!error || typeof error !== "object") return null;

	const reason = error.errors?.[0]?.reason;
	const location = error.errors?.[0]?.location;
	return [error.message, reason ? `(reason: ${reason}${location ? `, at: ${location}` : ""})` : null]
		.filter(Boolean)
		.join(" ");
}

function safeParse(text) {
	try {
		return JSON.parse(text);
	} catch {
		return text;
	}
}

/** @typedef {ReturnType<typeof createHttpClient>} HttpClient */
