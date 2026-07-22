import { ERROR_CODE } from "../constants.js";

/**
 * Expected failures travel as values. `throw` stays reserved for bugs.
 *
 * @template T
 * @typedef {{ ok: true, value: T } | { ok: false, error: SyncError }} Result
 */

/**
 * @typedef {object} SyncError
 * @property {string} code   one of ERROR_CODE
 * @property {string} message
 * @property {unknown} [detail]
 */

/** @template T @param {T} value @returns {Result<T>} */
export const ok = (value) => ({ ok: true, value });

/** @param {string} code @param {string} message @param {unknown} [detail] @returns {Result<never>} */
export const fail = (code, message, detail) => ({ ok: false, error: { code, message, detail } });

/** @param {unknown} cause @returns {Result<never>} */
export function fromException(cause) {
	if (cause instanceof Error && cause.name === "TimeoutError") {
		return fail(ERROR_CODE.TIMEOUT, "Upstream request timed out");
	}
	const message = cause instanceof Error ? cause.message : String(cause);
	return fail(ERROR_CODE.NETWORK, message, cause);
}

/**
 * Upstream APIs explain themselves in the response body; dropping that detail
 * turns every failure into a bare status code the user cannot act on.
 *
 * @param {SyncError} error @returns {string}
 */
export function describeError(error) {
	const detail = typeof error.detail === "string" ? error.detail : null;
	return `[${error.code}] ${error.message}${detail ? `\n        ${detail}` : ""}`;
}
