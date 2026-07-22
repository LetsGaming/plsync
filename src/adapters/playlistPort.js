/**
 * The contract every playlist backend implements. Callers depend on this, never
 * on Spotify- or YouTube-specific shapes; pagination, id quirks and auth style
 * stay inside the adapters.
 *
 * @typedef {object} PlaylistPort
 * @property {string} platform
 * @property {(playlistId: string) => Promise<import("../core/result.js").Result<import("../core/track.js").Track[]>>} listTracks
 * @property {(playlistId: string, tracks: import("../core/track.js").Track[]) => Promise<import("../core/result.js").Result<WriteReport>>} addTracks
 * @property {(playlistId: string, tracks: import("../core/track.js").Track[]) => Promise<import("../core/result.js").Result<WriteReport>>} removeTracks
 */

/**
 * Partial success is normal (quota runs out, one video is region-locked), so a
 * write reports per-track outcomes rather than collapsing to a single boolean.
 *
 * @typedef {object} WriteReport
 * @property {import("../core/track.js").Track[]} applied
 * @property {{ track: import("../core/track.js").Track, error: import("../core/result.js").SyncError }[]} failed
 * @property {boolean} stopped  true when a hard limit (quota) ended the batch early
 */

/** @returns {WriteReport} */
export const emptyWriteReport = () => ({ applied: [], failed: [], stopped: false });

/**
 * A resolver turns a track from one platform into ranked candidates on the
 * other. Separate from PlaylistPort because search and playlist mutation have
 * different failure modes, different quotas, and swappable implementations.
 *
 * @typedef {object} ResolverPort
 * @property {string} name
 * @property {(track: import("../core/track.js").Track) => Promise<import("../core/result.js").Result<import("../core/track.js").Track[]>>} findCandidates
 */
