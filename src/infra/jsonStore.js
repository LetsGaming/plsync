import { constants } from "node:fs";
import { access, mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

import { ERROR_CODE, STORE } from "../constants.js";
import { fail, ok } from "../core/result.js";

/**
 * Crash-safe JSON persistence: write to a sibling temp file, then rename.
 * A killed process leaves either the old file or the new one, never a stump.
 */

/**
 * @template T
 * @param {string} path
 * @param {T} fallback returned when the file does not exist yet
 * @returns {Promise<import("../core/result.js").Result<T>>}
 */
export async function readJson(path, fallback) {
	try {
		await access(path, constants.R_OK);
	} catch {
		return ok(fallback);
	}
	try {
		return ok(JSON.parse(await readFile(path, "utf8")));
	} catch (cause) {
		return fail(ERROR_CODE.PARSE, `Corrupt store at ${path}`, cause);
	}
}

/**
 * @param {string} path
 * @param {unknown} value
 * @returns {Promise<import("../core/result.js").Result<void>>}
 */
export async function writeJson(path, value) {
	const temporary = `${path}.tmp`;
	try {
		await mkdir(dirname(path), { recursive: true, mode: STORE.DIR_MODE });
		await writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: STORE.FILE_MODE });
		await rename(temporary, path);
		return ok(undefined);
	} catch (cause) {
		return fail(ERROR_CODE.NETWORK, `Cannot write ${path}`, cause);
	}
}
