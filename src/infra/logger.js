const LEVELS = Object.freeze({ debug: 10, info: 20, warn: 30, error: 40, silent: 100 });

/** Tokens that must never reach stdout or a log file. */
const SECRET_KEYS = /(access_token|refresh_token|client_secret|code_verifier|authorization|cookie)/i;

/** @param {unknown} value @returns {unknown} */
function redact(value) {
	if (value === null || typeof value !== "object") return value;
	if (Array.isArray(value)) return value.map(redact);
	return Object.fromEntries(
		Object.entries(value).map(([key, entry]) => [key, SECRET_KEYS.test(key) ? "[redacted]" : redact(entry)]),
	);
}

/**
 * @param {{ level?: keyof LEVELS, stream?: NodeJS.WriteStream }} [options]
 */
export function createLogger({ level = "info", stream = process.stderr } = {}) {
	const threshold = LEVELS[level] ?? LEVELS.info;

	const emit = (levelName, message, context) => {
		if (LEVELS[levelName] < threshold) return;
		const suffix = context === undefined ? "" : ` ${JSON.stringify(redact(context))}`;
		stream.write(`${levelName.padEnd(5)} ${message}${suffix}\n`);
	};

	return {
		debug: (message, context) => emit("debug", message, context),
		info: (message, context) => emit("info", message, context),
		warn: (message, context) => emit("warn", message, context),
		error: (message, context) => emit("error", message, context),
		/** User-facing output goes to stdout so it can be piped independently of logs. */
		print: (message) => process.stdout.write(`${message}\n`),
	};
}

/** @typedef {ReturnType<typeof createLogger>} Logger */
