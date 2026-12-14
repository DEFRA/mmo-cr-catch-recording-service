import { startCatchRecordEdit } from './start-catch-record-edit.js'
import { toPersistenceDocument } from '#/catch-recording/persistence/catch-record-mapper.js'
import { computeRequestFingerprint } from '#/catch-recording/persistence/idempotency-fingerprint.js'
import { isApplicationError } from '#/common/helpers/errors/application-error.js'
import {
  submittedExample,
  completeExample,
  newDraftExample,
  amendedDraftExample
} from '#/catch-recording/domain/__fixtures__/canonical-catch-record.fixtures.js'

const OWNER_USER_ID = submittedExample.ownerUserId
const AMENDMENT_REASON = 'Corrected landing weight'

function matchesFilterValue(documentValue, filterValue) {
  if (
    filterValue &&
    typeof filterValue === 'object' &&
    Array.isArray(filterValue.$in)
  ) {
    return filterValue.$in.includes(documentValue)
  }
  return documentValue === filterValue
}

function matchesFilter(document, filter) {
  return Object.entries(filter).every(([key, value]) =>
    matchesFilterValue(document[key], value)
  )
}

function buildFakeCollection({ uniqueIndexFields } = {}) {
  const store = new Map()
  let nextId = 1
  return {
    insertOne: vi.fn(async (document) => {
      if (uniqueIndexFields) {
        for (const existing of store.values()) {
          const isDuplicate = uniqueIndexFields.every(
            (field) => existing[field] === document[field]
          )
          if (isDuplicate) {
            const error = new Error('E11000 duplicate key error')
            error.code = 11000
            throw error
          }
        }
      }
      const id = document._id ?? `generated-${nextId++}`
      store.set(id, { ...document, _id: id })
      return { acknowledged: true, insertedId: id }
    }),
    findOne: vi.fn(async (filter) => {
      for (const document of store.values()) {
        if (matchesFilter(document, filter)) {
          return document
        }
      }
      return null
    }),
    findOneAndUpdate: vi.fn(async (filter, update) => {
      for (const [id, document] of store.entries()) {
        if (matchesFilter(document, filter)) {
          const updated = { ...document, ...(update.$set ?? {}) }
          if (update.$inc) {
            for (const [key, amount] of Object.entries(update.$inc)) {
              updated[key] = (document[key] ?? 0) + amount
            }
          }
          store.set(id, updated)
          return updated
        }
      }
      return null
    }),
    createIndex: vi.fn(),
    store
  }
}

function buildFakeDb() {
  const collections = {
    'catch-records': buildFakeCollection(),
    'catch-record-history': buildFakeCollection(),
    'catch-idempotency-claims': buildFakeCollection({
      uniqueIndexFields: [
        'ownerUserId',
        'operationScope',
        'idempotencyKey',
        'resourceId'
      ]
    })
  }

  return { collection: vi.fn((name) => collections[name]), collections }
}

function seedCatchRecord(db, fixture) {
  db.collections['catch-records'].store.set(
    fixture.id,
    toPersistenceDocument(fixture)
  )
}

function authenticationContext(userId = OWNER_USER_ID) {
  return Object.freeze({ userId, scopes: Object.freeze([]) })
}

describe('#startCatchRecordEdit', () => {
  test('Should return an eligible submitted record to DRAFT with hasUnsubmittedChanges = true', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, submittedExample)

    const response = await startCatchRecordEdit({
      db,
      authenticationContext: authenticationContext(),
      catchRecordId: submittedExample.id,
      amendmentReason: AMENDMENT_REASON,
      expectedVersion: submittedExample.version
    })

    expect(response.status).toBe('DRAFT')
    expect(response.displayStatus).toBe('Amended')
    expect(response.version).toBe(submittedExample.version + 1)
    expect(response.progress.hasUnsubmittedChanges).toBe(true)
    expect(response.progress.numberOfSubmissions).toBe(
      submittedExample.numberOfSubmissions
    )

    const historyInsert =
      db.collections['catch-record-history'].insertOne.mock.calls[0][0]
    expect(historyInsert.eventType).toBe('EDIT_STARTED')
  })

  test('Should atomically store the amendment attribution and record it in the history event', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, submittedExample)

    await startCatchRecordEdit({
      db,
      authenticationContext: authenticationContext(),
      catchRecordId: submittedExample.id,
      amendmentReason: AMENDMENT_REASON,
      expectedVersion: submittedExample.version,
      callerSnapshot: {
        displayName: 'A Fisher',
        grantedRoles: [
          { vesselId: submittedExample.vessel.id, roleId: 'owner' }
        ]
      }
    })

    const { $set } =
      db.collections['catch-records'].findOneAndUpdate.mock.calls[0][1]
    expect($set.amendmentReason).toBe(AMENDMENT_REASON)
    expect($set.amendment).toEqual({
      reason: AMENDMENT_REASON,
      amendedBy: {
        kind: 'user',
        id: OWNER_USER_ID,
        displayName: 'A Fisher',
        role: 'Owner (Nominee)'
      },
      amendedAt: expect.any(String)
    })
    const historyInsert =
      db.collections['catch-record-history'].insertOne.mock.calls[0][0]
    expect(historyInsert.metadata).toEqual({
      amendmentNumber: submittedExample.numberOfSubmissions,
      reason: AMENDMENT_REASON
    })
    expect(historyInsert.actor.role).toBe('Owner (Nominee)')
  })

  test('Should also accept an eligible COMPLETE record', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, completeExample)

    const response = await startCatchRecordEdit({
      db,
      authenticationContext: authenticationContext(completeExample.ownerUserId),
      catchRecordId: completeExample.id,
      amendmentReason: AMENDMENT_REASON,
      expectedVersion: completeExample.version
    })

    expect(response.status).toBe('DRAFT')
    expect(response.progress.hasUnsubmittedChanges).toBe(true)
  })

  test('Should preserve the catch record id, friendly reference, submission count, and artifacts', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, submittedExample)

    const response = await startCatchRecordEdit({
      db,
      authenticationContext: authenticationContext(),
      catchRecordId: submittedExample.id,
      amendmentReason: AMENDMENT_REASON,
      expectedVersion: submittedExample.version
    })

    expect(response.id).toBe(submittedExample.id)
    expect(response.catchRecordReference).toBe(
      submittedExample.catchRecordReference
    )

    const storedDocument = db.collections['catch-records'].store.get(
      submittedExample.id
    )
    expect(storedDocument.artifacts).toEqual(submittedExample.artifacts)
    expect(storedDocument.numberOfSubmissions).toBe(
      submittedExample.numberOfSubmissions
    )
    expect(storedDocument.amendmentReason).toBe(AMENDMENT_REASON)
  })

  test('Should reject an already-DRAFT record (never-submitted)', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, newDraftExample)

    await expect(
      startCatchRecordEdit({
        db,
        authenticationContext: authenticationContext(),
        catchRecordId: newDraftExample.id,
        amendmentReason: AMENDMENT_REASON,
        expectedVersion: newDraftExample.version
      })
    ).rejects.toMatchObject({
      category: 'INVALID_LIFECYCLE_TRANSITION',
      code: 'CATCH_RECORD_EDIT_START_INELIGIBLE'
    })
  })

  test('Should reject an already-DRAFT amended record', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, amendedDraftExample)

    await expect(
      startCatchRecordEdit({
        db,
        authenticationContext: authenticationContext(),
        catchRecordId: amendedDraftExample.id,
        amendmentReason: AMENDMENT_REASON,
        expectedVersion: amendedDraftExample.version
      })
    ).rejects.toMatchObject({ code: 'CATCH_RECORD_EDIT_START_INELIGIBLE' })
  })

  test('Should reject a stale expected version with VERSION_CONFLICT', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, submittedExample)

    await expect(
      startCatchRecordEdit({
        db,
        authenticationContext: authenticationContext(),
        catchRecordId: submittedExample.id,
        amendmentReason: AMENDMENT_REASON,
        expectedVersion: submittedExample.version + 5
      })
    ).rejects.toMatchObject({ category: 'VERSION_CONFLICT' })
  })

  test('Should reject a missing catch record', async () => {
    const db = buildFakeDb()

    await expect(
      startCatchRecordEdit({
        db,
        authenticationContext: authenticationContext(),
        catchRecordId: 'does-not-exist',
        amendmentReason: AMENDMENT_REASON,
        expectedVersion: 1
      })
    ).rejects.toMatchObject({ category: 'RESOURCE_NOT_FOUND' })
  })

  test('Should reject a horizontal edit-start attempt by a different owner as not found', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, submittedExample)

    await expect(
      startCatchRecordEdit({
        db,
        authenticationContext: authenticationContext('a-different-owner'),
        catchRecordId: submittedExample.id,
        amendmentReason: AMENDMENT_REASON,
        expectedVersion: submittedExample.version
      })
    ).rejects.toMatchObject({ category: 'RESOURCE_NOT_FOUND' })
  })

  test('Should replay the stored result for a repeated idempotency key without re-incrementing the version', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, submittedExample)
    const idempotencyKey = 'retry-key'

    const first = await startCatchRecordEdit({
      db,
      authenticationContext: authenticationContext(),
      catchRecordId: submittedExample.id,
      amendmentReason: AMENDMENT_REASON,
      expectedVersion: submittedExample.version,
      idempotencyKey
    })

    const second = await startCatchRecordEdit({
      db,
      authenticationContext: authenticationContext(),
      catchRecordId: submittedExample.id,
      amendmentReason: AMENDMENT_REASON,
      expectedVersion: submittedExample.version,
      idempotencyKey
    })

    expect(second).toEqual(first)
  })

  test('Should reject a concurrent duplicate request for the same idempotency key as IN_PROGRESS', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, submittedExample)
    const idempotencyKey = 'concurrent-key'

    const fingerprint = computeRequestFingerprint({
      operationScope: 'EDIT_START',
      idempotencyKey,
      allowedFields: ['expectedVersion', 'amendmentReason'],
      semanticInput: {
        expectedVersion: submittedExample.version,
        amendmentReason: AMENDMENT_REASON
      }
    })
    db.collections['catch-idempotency-claims'].store.set('pending-claim', {
      _id: 'pending-claim',
      ownerUserId: OWNER_USER_ID,
      operationScope: 'EDIT_START',
      idempotencyKey,
      resourceId: submittedExample.id,
      fingerprint,
      state: 'PENDING',
      createdAt: new Date().toISOString()
    })

    await expect(
      startCatchRecordEdit({
        db,
        authenticationContext: authenticationContext(),
        catchRecordId: submittedExample.id,
        amendmentReason: AMENDMENT_REASON,
        expectedVersion: submittedExample.version,
        idempotencyKey
      })
    ).rejects.toMatchObject({
      category: 'IDEMPOTENCY_CONFLICT',
      code: 'IDEMPOTENCY_REQUEST_IN_PROGRESS'
    })
  })

  test('Should satisfy isApplicationError for every thrown error', async () => {
    const db = buildFakeDb()

    await expect(
      startCatchRecordEdit({
        db,
        authenticationContext: authenticationContext(),
        catchRecordId: 'does-not-exist',
        amendmentReason: AMENDMENT_REASON,
        expectedVersion: 1
      })
    ).rejects.toSatisfy(isApplicationError)
  })
})

describe('#startCatchRecordEdit as staff', () => {
  const STAFF_USER_ID = 'staff-user-1'
  const staffContext = Object.freeze({
    userId: STAFF_USER_ID,
    kind: 'staff',
    scopes: Object.freeze([])
  })
  const callerSnapshot = { displayName: 'Helen Helpline', roleName: 'Helpline' }

  function staffEdit(db, overrides = {}) {
    return startCatchRecordEdit({
      db,
      authenticationContext: staffContext,
      catchRecordId: submittedExample.id,
      amendmentReason: AMENDMENT_REASON,
      expectedVersion: submittedExample.version,
      callerSnapshot,
      ...overrides
    })
  }

  test('Should reopen a submitted record of another owner and attribute the amendment to the staff member', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, submittedExample)

    const response = await staffEdit(db)

    expect(response.status).toBe('DRAFT')
    const [filter, { $set }] =
      db.collections['catch-records'].findOneAndUpdate.mock.calls[0]
    expect(filter.ownerUserId).toBe(OWNER_USER_ID)
    expect($set.amendment.amendedBy).toEqual({
      kind: 'staff',
      id: STAFF_USER_ID,
      displayName: 'Helen Helpline',
      role: 'Helpline'
    })
    expect($set.updatedBy).toBe(OWNER_USER_ID)

    const history =
      db.collections['catch-record-history'].insertOne.mock.calls[0][0]
    expect(history).toMatchObject({
      eventType: 'EDIT_STARTED',
      ownerUserId: OWNER_USER_ID,
      actorUserId: STAFF_USER_ID,
      actor: { kind: 'staff' }
    })
  })

  test('Should replay a repeated staff request without a second amendment, scoped to the staff caller', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, submittedExample)

    await staffEdit(db, { idempotencyKey: 'staff-edit-1' })
    await staffEdit(db, { idempotencyKey: 'staff-edit-1' })

    expect(
      db.collections['catch-records'].findOneAndUpdate.mock.calls.filter(
        ([, update]) => update.$set?.amendment
      )
    ).toHaveLength(1)
    expect(
      db.collections['catch-idempotency-claims'].insertOne.mock.calls[0][0]
        .ownerUserId
    ).toBe(STAFF_USER_ID)
  })

  test('Should refuse a staff edit-start on a never-submitted draft with ADMIN_ACTION_NOT_PERMITTED', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, newDraftExample)

    await expect(
      staffEdit(db, { catchRecordId: newDraftExample.id })
    ).rejects.toMatchObject({
      category: 'AUTHORISATION_FAILURE',
      code: 'ADMIN_ACTION_NOT_PERMITTED'
    })
    expect(
      db.collections['catch-records'].findOneAndUpdate
    ).not.toHaveBeenCalled()
  })

  test('Should keep the existing stale If-Match behaviour for staff', async () => {
    const db = buildFakeDb()
    seedCatchRecord(db, submittedExample)

    await expect(
      staffEdit(db, { expectedVersion: submittedExample.version + 5 })
    ).rejects.toMatchObject({ category: 'VERSION_CONFLICT' })
  })
})
