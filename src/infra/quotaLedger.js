import { join } from "node:path";

import { ERROR_CODE, STORE, YOUTUBE } from "../constants.js";
import { fail, ok } from "../core/result.js";
import { readJson, writeJson } from "./jsonStore.js";

/**
 * YouTube runs three independent daily buckets, all resetting at midnight
 * Pacific: 10,000 general units, 100 search.list calls, 100 videos.insert calls.
 * We meter locally so a run stops cleanly and resumes tomorrow instead of
 * walking into a wall of 403s halfway through a batch of writes.
 */

/** Current date in the reset timezone, e.g. "2026-07-22". */
function currentQuotaDay(now = new Date()) {
	return new Intl.DateTimeFormat("en-CA", {
		timeZone: YOUTUBE.QUOTA.RESET_TIMEZONE,
		year: "numeric",
		month: "2-digit",
		day: "2-digit",
	}).format(now);
}

/**
 * @param {{ dataDir: string, limits?: { dailyUnits?: number, dailySearchCalls?: number } }} deps
 */
export function createQuotaLedger({ dataDir, limits = {} }) {
	const path = join(dataDir, STORE.QUOTA_FILE);
	const dailyUnits = limits.dailyUnits ?? YOUTUBE.QUOTA.DAILY_UNITS;
	const dailySearchCalls = limits.dailySearchCalls ?? YOUTUBE.QUOTA.DAILY_SEARCH_CALLS;
	const empty = () => ({ day: currentQuotaDay(), units: 0, searchCalls: 0 });

	let ledger = empty();

	async function load() {
		const stored = await readJson(path, null);
		const value = stored.ok ? stored.value : null;
		ledger = value && value.day === currentQuotaDay() ? value : empty();
		return ok(undefined);
	}

	const persist = () => writeJson(path, ledger);

	const remaining = () => ({
		units: Math.max(dailyUnits - ledger.units, 0),
		searchCalls: Math.max(dailySearchCalls - ledger.searchCalls, 0),
	});

	/**
	 * Reserves budget before a call is made. Returns a typed QUOTA failure when
	 * the bucket is empty so callers can degrade instead of erroring out.
	 *
	 * @param {number} cost
	 * @param {{ search?: boolean }} [options]
	 */
	async function reserve(cost, { search = false } = {}) {
		if (ledger.day !== currentQuotaDay()) ledger = empty();
		const left = remaining();
		if (left.units < cost) {
			return fail(ERROR_CODE.QUOTA, `YouTube unit budget exhausted (${dailyUnits}/day, resets midnight PT)`);
		}
		if (search && left.searchCalls < 1) {
			return fail(
				ERROR_CODE.QUOTA,
				`YouTube search budget exhausted (${dailySearchCalls} search calls/day, resets midnight PT)`,
			);
		}
		ledger.units += cost;
		if (search) ledger.searchCalls += 1;
		await persist();
		return ok(undefined);
	}

	/** Gives budget back when a reserved call never actually happened. */
	async function refund(cost, { search = false } = {}) {
		ledger.units = Math.max(ledger.units - cost, 0);
		if (search) ledger.searchCalls = Math.max(ledger.searchCalls - 1, 0);
		await persist();
	}

	const snapshot = () => ({ day: ledger.day, spent: { ...ledger }, remaining: remaining(), dailyUnits, dailySearchCalls });

	return { load, reserve, refund, remaining, snapshot };
}

/** @typedef {ReturnType<typeof createQuotaLedger>} QuotaLedger */
