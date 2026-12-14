/**
 * Admin UI Support F-3.6: the derived, normalised search fields behind the staff "contains" search.
 *
 * Contains matching on millions of records cannot use an unanchored regex (a collection scan), so each
 * submitted record carries normalised text plus its distinct 3-character grams. A search term is turned
 * into the same grams, the multikey index narrows the candidates with `$all`, and a regex on the stored
 * normalised text then confirms true contiguous matches on that small candidate set.
 *
 * Pure and framework-neutral. The fields are derived data only (nothing not already on the record).
 */

export const TRIGRAM_LENGTH = 3

/** Longest accepted search term; bounds the number of grams and the regex a caller can force. */
export const MAX_SEARCH_TERM_LENGTH = 64

/** Separator between fields in a stored `…SearchText`. It is outside the normalised alphabet, so a
 * search term can never match across two fields. */
export const SEARCH_FIELD_SEPARATOR = '|'

const NON_SEARCHABLE_CHARACTERS = /[^\p{L}\p{N}\s]/gu
const WHITESPACE_RUN = /\s+/gu

/**
 * Lower-cases, removes punctuation (so `GBR-AB12` and `gbrab12` match each other) and collapses
 * whitespace.
 *
 * @param {unknown} value
 * @returns {string}
 */
export function normaliseSearchText(value) {
  if (typeof value !== 'string') {
    return ''
  }

  return value
    .toLowerCase()
    .replaceAll(NON_SEARCHABLE_CHARACTERS, '')
    .replaceAll(WHITESPACE_RUN, ' ')
    .trim()
}

/**
 * The distinct 3-character grams of already-normalised text.
 *
 * @param {string} normalisedText
 * @returns {string[]}
 */
export function buildTrigrams(normalisedText) {
  const grams = new Set()
  for (
    let start = 0;
    start + TRIGRAM_LENGTH <= normalisedText.length;
    start += 1
  ) {
    grams.add(normalisedText.slice(start, start + TRIGRAM_LENGTH))
  }

  return [...grams]
}

function buildField(values) {
  const normalised = values
    .map(normaliseSearchText)
    .filter((text) => text.length > 0)

  return {
    text: normalised.join(SEARCH_FIELD_SEPARATOR),
    trigrams: [...new Set(normalised.flatMap(buildTrigrams))]
  }
}

/**
 * Builds every derived search field for one record. Rebuilt on each submission commit.
 *
 * @param {Object} input
 * @param {string} input.catchRecordReference
 * @param {{ nameSnapshot?: string, externalMarkSnapshot?: string, rssSnapshot?: string,
 *   adminPortSnapshot?: { code?: string, name?: string }|null }} [input.vessel]
 * @param {{ displayName?: string|null }|null} [input.createdBySnapshot]
 * @returns {Readonly<Record<string, string|string[]>>}
 */
export function buildAdminSearchFields({
  catchRecordReference,
  vessel,
  createdBySnapshot
}) {
  const vesselValues = [
    vessel?.nameSnapshot,
    vessel?.externalMarkSnapshot,
    vessel?.rssSnapshot
  ]
  const creatorValues = [createdBySnapshot?.displayName]
  const all = buildField([
    catchRecordReference,
    ...vesselValues,
    ...creatorValues
  ])
  const vesselField = buildField(vesselValues)
  const creator = buildField(creatorValues)
  const adminPort = buildField([
    vessel?.adminPortSnapshot?.name,
    vessel?.adminPortSnapshot?.code
  ])

  return Object.freeze({
    searchText: all.text,
    searchTrigrams: all.trigrams,
    vesselSearchText: vesselField.text,
    vesselSearchTrigrams: vesselField.trigrams,
    creatorSearchText: creator.text,
    creatorSearchTrigrams: creator.trigrams,
    adminPortSearchText: adminPort.text,
    adminPortSearchTrigrams: adminPort.trigrams
  })
}

/** The persisted search field names, never exposed on any response. */
export const ADMIN_SEARCH_FIELD_NAMES = Object.freeze(
  Object.keys(buildAdminSearchFields({ catchRecordReference: '', vessel: {} }))
)

/**
 * The index-assisted predicate for one search term against one search field pair.
 *
 * @param {'search'|'vesselSearch'|'creatorSearch'|'adminPortSearch'} prefix
 * @param {string} term raw caller term (already length-checked)
 * @returns {object|null} `null` when the term normalises to nothing (it then narrows nothing)
 */
export function buildContainsPredicate(prefix, term) {
  const normalised = normaliseSearchText(term)
  if (normalised.length === 0) {
    return null
  }

  const confirm = {
    [`${prefix}Text`]: { $regex: escapeRegex(normalised) }
  }
  if (normalised.length < TRIGRAM_LENGTH) {
    return confirm
  }

  return {
    [`${prefix}Trigrams`]: { $all: buildTrigrams(normalised) },
    ...confirm
  }
}

function escapeRegex(text) {
  return text.replaceAll(/[.*+?^${}()|[\]\\]/gu, String.raw`\$&`)
}
