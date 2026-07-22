import { createInterface } from "node:readline/promises";

/**
 * Minimal question/answer wrapper, isolated behind a factory so the setup flow
 * can be driven by a scripted prompt in tests instead of a real terminal.
 */
export function createPrompt({ input = process.stdin, output = process.stdout } = {}) {
	const readline = createInterface({ input, output });

	return {
		/** @param {string} question @returns {Promise<string>} */
		async ask(question) {
			return (await readline.question(`${question} `)).trim();
		},

		/**
		 * Re-asks until the answer passes, so a typo cannot land in the config.
		 *
		 * @param {string} question
		 * @param {(value: string) => string|null} problemOf a complaint, or null when acceptable
		 * @param {(problem: string) => void} onProblem
		 */
		async askUntilValid(question, problemOf, onProblem) {
			for (;;) {
				const answer = await this.ask(question);
				const problem = problemOf(answer);
				if (!problem) return answer;
				onProblem(problem);
			}
		},

		close: () => readline.close(),
	};
}
