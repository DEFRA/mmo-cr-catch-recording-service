import { randomUUID } from 'node:crypto'

import { getCatchNotesCollection } from './catch-notes-collection.js'
import { assertPlainString } from './persistence-guards.js'
import { unexpectedPersistenceError } from './catch-persistence-errors.js'

export { ensureCatchNoteIndexes } from './catch-notes-collection.js'

/**
 * `CatchNotesPersistence`: append-only storage of immutable staff trip notes (Admin UI Support F-7).
 *
 * No update, replace or delete primitive is exported: a note can only be appended and read. The per-record
 * `sequence` starts at 1 and is guarded by a unique index; the catch record itself is never written.
 */

/** Notes are read newest first; the explicit projection keeps the stored `_id` out of the result. */
const NOTE_PROJECTION = Object.freeze({
  _id: 1,
  sequence: 1,
  text: 1,
  createdAt: 1,
  author: 1
})

function toNote(document) {
  return Object.freeze({
    id: document._id,
    sequence: document.sequence,
    text: document.text,
    createdAt: document.createdAt,
    author: Object.freeze({
      id: document.author.id,
      displayName: document.author.displayName ?? null,
      role: document.author.role ?? null
    })
  })
}

const DUPLICATE_KEY_ERROR_CODE = 11000
const MAX_SEQUENCE_ATTEMPTS = 5

async function nextNoteSequence(collection, catchRecordId) {
  const latest = await collection.findOne(
    { catchRecordId },
    { sort: { sequence: -1 }, projection: { sequence: 1 } }
  )

  return (latest?.sequence ?? 0) + 1
}

/**
 * Inserts the note under the next per-record number. The unique `{ catchRecordId, sequence }` index makes
 * two concurrent writers collide rather than share a number; the loser re-reads and retries, so the
 * numbers stay gap-free and the catch record itself is never written.
 */
async function insertWithNextSequence(collection, base) {
  for (let attempt = 1; attempt <= MAX_SEQUENCE_ATTEMPTS; attempt += 1) {
    const document = {
      ...base,
      sequence: await nextNoteSequence(collection, base.catchRecordId)
    }
    try {
      await collection.insertOne(document)

      return document
    } catch (error) {
      if (
        error?.code !== DUPLICATE_KEY_ERROR_CODE ||
        attempt === MAX_SEQUENCE_ATTEMPTS
      ) {
        throw error
      }
    }
  }

  throw new Error('note sequence allocation exhausted')
}

/**
 * @param {import('mongodb').Db} db
 * @param {{
 *   catchRecordId: string,
 *   text: string,
 *   createdAt: string,
 *   author: { id: string, displayName: string|null, role: string|null }
 * }} input an already validated note; the author is the trusted staff caller snapshot
 * @returns {Promise<Readonly<object>>} the appended note
 */
export async function appendCatchNote(
  db,
  { catchRecordId, text, createdAt, author }
) {
  assertPlainString(catchRecordId, 'catchRecordId')
  assertPlainString(text, 'text')
  assertPlainString(createdAt, 'createdAt')
  assertPlainString(author?.id, 'author.id')

  try {
    const document = await insertWithNextSequence(getCatchNotesCollection(db), {
      _id: randomUUID(),
      catchRecordId,
      text,
      createdAt,
      author: {
        id: author.id,
        displayName: author.displayName ?? null,
        role: author.role ?? null
      }
    })

    return toNote(document)
  } catch (error) {
    throw unexpectedPersistenceError(error)
  }
}

/**
 * @param {import('mongodb').Db} db
 * @param {{ catchRecordId: string, noteId: string }} params
 * @returns {Promise<Readonly<object>|null>}
 */
export async function findCatchNoteById(db, { catchRecordId, noteId }) {
  assertPlainString(catchRecordId, 'catchRecordId')
  assertPlainString(noteId, 'noteId')

  try {
    const document = await getCatchNotesCollection(db).findOne(
      { _id: noteId, catchRecordId },
      { projection: NOTE_PROJECTION }
    )

    return document ? toNote({ ...document }) : null
  } catch (error) {
    throw unexpectedPersistenceError(error)
  }
}

/**
 * Newest-first, bounded page of a record's notes.
 *
 * @param {import('mongodb').Db} db
 * @param {{ catchRecordId: string, page: number, pageSize: number }} params 1-based page
 * @returns {Promise<{ notes: ReadonlyArray<object>, totalItems: number }>}
 */
export async function listCatchNotesPage(
  db,
  { catchRecordId, page, pageSize }
) {
  assertPlainString(catchRecordId, 'catchRecordId')
  if (!Number.isInteger(page) || page < 1 || !Number.isInteger(pageSize)) {
    throw new TypeError('"page" and "pageSize" must be positive integers')
  }

  try {
    const collection = getCatchNotesCollection(db)
    const [documents, totalItems] = await Promise.all([
      collection
        .find({ catchRecordId }, { projection: NOTE_PROJECTION })
        .sort({ sequence: -1 })
        .skip((page - 1) * pageSize)
        .limit(pageSize)
        .toArray(),
      collection.countDocuments({ catchRecordId })
    ])

    return { notes: documents.map(toNote), totalItems }
  } catch (error) {
    throw unexpectedPersistenceError(error)
  }
}
