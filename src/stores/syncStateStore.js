import { join } from "node:path";

import { STORE } from "../constants.js";
import { readJson, writeJson } from "../infra/jsonStore.js";

/**
 * Per-pair snapshot of the last successfully synced state. The planner needs it
 * to tell an addition on one side from a deletion on the other; without it a
 * two-way sync degenerates into an ever-growing union.
 */

const emptyState = () => ({ version: STORE.SCHEMA_VERSION, pairs: {} });

/** @param {{ dataDir: string, now?: () => number }} deps */
export function createSyncStateStore({ dataDir, now = Date.now }) {
	const path = join(dataDir, STORE.STATE_FILE);
	let state = emptyState();

	async function load() {
		const stored = await readJson(path, null);
		state = stored.ok && stored.value?.version === STORE.SCHEMA_VERSION ? stored.value : emptyState();
		return state;
	}

	/** @returns {{ links: import("../core/plan.js").Link[], lastRunAt: number|null }} */
	const getPair = (name) => state.pairs[name] ?? { links: [], lastRunAt: null };

	/** @param {string} name @param {import("../core/plan.js").Link[]} links */
	function setPair(name, links) {
		state.pairs[name] = { links, lastRunAt: now() };
	}

	const save = () => writeJson(path, state);

	return { load, save, getPair, setPair, all: () => state.pairs };
}
