import { normaliseSearchText } from '#/catch-recording/domain/admin-search-text.js'
import { listCatchEntryVocabulary } from '#/catch-recording/persistence/catch-entries-persistence.js'

/**
 * The cached vocabularies behind the catch-entry contains filters (Admin UI Support F-8.5). A contains
 * filter on `species`, `gearType`, `port` or `adminPort` is matched in memory against the small set of
 * distinct values already present in `catch-entries`, then translated to an exact `$in` list. No
 * Reference Data call is ever made, and nothing scans the entries on the request path.
 *
 * The cache is per process and expires after the configured TTL, so a newly seen species is searchable
 * within one TTL on every instance.
 */

const MILLISECONDS_PER_SECOND = 1000

const cache = new Map()

/** Test seam: forgets every cached vocabulary. */
export function resetVocabularyCache() {
  cache.clear()
}

async function loadVocabulary({ db, vocabulary, ttlSeconds, now }) {
  const cached = cache.get(vocabulary)
  if (cached && cached.expiresAt > now) {
    return cached.values
  }

  const values = await listCatchEntryVocabulary(db, { vocabulary })
  cache.set(vocabulary, {
    values,
    expiresAt: now + ttlSeconds * MILLISECONDS_PER_SECOND
  })
  return values
}

function matchesTerm(value, normalisedTerm) {
  return (
    normaliseSearchText(value.name).includes(normalisedTerm) ||
    normaliseSearchText(value.key).includes(normalisedTerm)
  )
}

/**
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {ReadonlyArray<'species'|'gear'|'departurePort'|'returnPort'|'adminPort'>} input.vocabularies
 *   the vocabularies to search (their values are merged, de-duplicated by key)
 * @param {string} input.term the raw caller term
 * @param {number} input.ttlSeconds
 * @param {number} [input.now] injectable clock (milliseconds)
 * @returns {Promise<string[]>} the distinct stored keys whose name or code contains the term
 */
export async function resolveVocabularyKeys({
  db,
  vocabularies,
  term,
  ttlSeconds,
  now = Date.now()
}) {
  const normalisedTerm = normaliseSearchText(term)
  const keys = new Set()

  // Punctuation alone normalises to nothing, which would otherwise "contain-match" every value
  if (normalisedTerm === '') {
    return []
  }

  for (const vocabulary of vocabularies) {
    const values = await loadVocabulary({ db, vocabulary, ttlSeconds, now })
    for (const value of values) {
      if (matchesTerm(value, normalisedTerm)) {
        keys.add(value.key)
      }
    }
  }

  return [...keys]
}
