/**
 * Walks a collection in ascending `_id` order in bounded batches, so a run can be resumed from the last
 * processed `_id` (`afterId`) and never holds more than `batchSize` documents. With `recordId` it yields
 * the one matching document (if any) and stops.
 *
 * @param {Object} input
 * @param {import('mongodb').Collection} input.collection
 * @param {object} [input.filter]
 * @param {object} [input.projection]
 * @param {number} input.batchSize
 * @param {string} [input.afterId]
 * @param {string} [input.recordId]
 * @returns {AsyncGenerator<object[]>}
 */
export async function* iterateRecordBatches({
  collection,
  filter = {},
  projection,
  batchSize,
  afterId,
  recordId
}) {
  const options = projection ? { projection } : {}

  if (recordId !== undefined) {
    const document = await collection.findOne(
      { ...filter, _id: recordId },
      options
    )
    if (document) {
      yield [document]
    }
    return
  }

  let cursor = afterId
  for (;;) {
    const batch = await collection
      .find(
        cursor === undefined ? filter : { ...filter, _id: { $gt: cursor } },
        options
      )
      .sort({ _id: 1 })
      .limit(batchSize)
      .toArray()

    if (batch.length === 0) {
      return
    }

    yield batch
    cursor = batch.at(-1)._id

    if (batch.length < batchSize) {
      return
    }
  }
}

/** Records that have been submitted at least once - the only ones the admin read model covers. */
export const SUBMITTED_RECORD_FILTER = Object.freeze({
  numberOfSubmissions: Object.freeze({ $gte: 1 })
})

/**
 * Failure detail that is safe to report: the error name only, never its message (which could carry a
 * URL or credential fragment).
 *
 * @param {unknown} error
 * @returns {string}
 */
export function safeErrorName(error) {
  return typeof error?.code === 'string' ? error.code : (error?.name ?? 'Error')
}

const MAXIMUM_REPORTED_FAILURES = 50

/**
 * Records one failed record in a report, bounded so a systemic failure cannot grow the report.
 *
 * @param {{ failed: number, failures: Array<{ id: string, error: string }> }} report
 * @param {string} id
 * @param {unknown} error
 */
export function recordFailure(report, id, error) {
  report.failed += 1
  if (report.failures.length < MAXIMUM_REPORTED_FAILURES) {
    report.failures.push({ id, error: safeErrorName(error) })
  }
}
