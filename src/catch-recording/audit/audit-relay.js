import { acquireLock } from '#/common/helpers/mongo-lock.js'
import {
  listDueAuditEvents,
  markAuditEventsDelivered,
  readAuditOutboxStats,
  scheduleAuditEventRetry
} from '#/catch-recording/persistence/audit-outbox-persistence.js'
import {
  logDebug,
  logError,
  logInfo
} from '#/common/helpers/logging/trace-log.js'

/** The single relay leader lock, taken through the existing `mongo-locks` helper (PRD F-10.5). */
export const AUDIT_RELAY_LOCK_RESOURCE = 'audit-outbox-relay'

const MAXIMUM_BATCHES_PER_CYCLE = 10
const SECONDS_PER_MINUTE = 60
const MAXIMUM_BACKOFF_EXPONENT = 30

/** Exponential backoff from the number of attempts already made, capped. */
export function computeBackoffMs({ attempts, baseMs, maxMs }) {
  return Math.min(
    maxMs,
    baseMs * 2 ** Math.min(attempts, MAXIMUM_BACKOFF_EXPONENT)
  )
}

async function recordOutcome({
  db,
  due,
  acceptedEventIds,
  errorCode,
  now,
  backoffBaseMs,
  backoffMaxMs
}) {
  const accepted = new Set(acceptedEventIds)
  await markAuditEventsDelivered(db, { eventIds: [...accepted], now })

  const failed = due.filter((entry) => !accepted.has(entry.eventId))
  for (const entry of failed) {
    await scheduleAuditEventRetry(db, {
      eventId: entry.eventId,
      nextAttemptAt: new Date(
        now.getTime() +
          computeBackoffMs({
            attempts: entry.attempts,
            baseMs: backoffBaseMs,
            maxMs: backoffMaxMs
          })
      ),
      errorCode: errorCode ?? 'UNKNOWN'
    })
  }

  return { delivered: accepted.size, failed: failed.length }
}

function reportStats({
  stats,
  logger,
  metrics,
  alertOldestPendingMinutes,
  summary
}) {
  const alert =
    stats.oldestPendingAgeSeconds >
    alertOldestPendingMinutes * SECONDS_PER_MINUTE
  const fields = {
    event: 'audit-outbox-stats',
    pendingCount: stats.pendingCount,
    oldestPendingAgeSeconds: stats.oldestPendingAgeSeconds,
    delivered: summary.delivered,
    failed: summary.failed,
    alert
  }

  if (alert) {
    logError({
      journey: 'AUDIT',
      entity: 'AUDIT-OUTBOX',
      fn: 'reportStats',
      message: 'OLDEST-PENDING-OVER-THRESHOLD',
      data: fields,
      error: undefined,
      logger
    })
  } else if (summary.delivered + summary.failed > 0) {
    logInfo({
      journey: 'AUDIT',
      entity: 'AUDIT-OUTBOX',
      fn: 'reportStats',
      message: 'SUCCESS',
      data: fields,
      logger
    })
  } else {
    // An idle cycle is not logged
  }

  Promise.resolve(
    metrics?.counter?.('AuditEventsDelivered', summary.delivered)
  ).catch(() => {})
  Promise.resolve(
    metrics?.counter?.('AuditDeliveryFailures', summary.failed)
  ).catch(() => {})

  return alert
}

async function drain({ db, client, now, batchSize, backoff }) {
  const summary = { delivered: 0, failed: 0 }

  for (let batch = 0; batch < MAXIMUM_BATCHES_PER_CYCLE; batch += 1) {
    const due = await listDueAuditEvents(db, { now, limit: batchSize })
    if (due.length === 0) {
      break
    }

    const { acceptedEventIds, errorCode } = await client.deliver(
      due.map((entry) => entry.payload)
    )
    const outcome = await recordOutcome({
      db,
      due,
      acceptedEventIds,
      errorCode,
      now,
      ...backoff
    })
    summary.delivered += outcome.delivered
    summary.failed += outcome.failed

    // A failure is retried later, never in a tight loop; a short batch means nothing more is due
    if (outcome.failed > 0 || due.length < batchSize) {
      break
    }
  }

  return summary
}

/**
 * One relay cycle (Appendix D.2): take the leader lock, deliver due outbox entries in order in batches, mark
 * the accepted ones delivered, count a failed attempt and schedule a backed-off retry for the rest, then
 * report the outbox depth and the age of its oldest undelivered entry. Another instance holding the lock
 * makes this cycle a no-op. It never throws: a database or delivery failure ends the cycle and the entries
 * are simply due again later.
 *
 * @param {Object} input
 * @param {import('mongodb').Db} input.db
 * @param {{ lock: Function }} input.locker the existing `mongo-locks` lock manager
 * @param {{ deliver: Function, available: boolean }} input.client
 * @param {{ info?: Function, error?: Function }} [input.logger]
 * @param {{ counter?: Function }} [input.metrics]
 * @param {Date} [input.now]
 * @param {number} input.batchSize
 * @param {number} input.backoffBaseMs
 * @param {number} input.backoffMaxMs
 * @param {number} input.alertOldestPendingMinutes
 * @returns {Promise<{ skipped: boolean, delivered: number, failed: number, alert: boolean }>}
 */
export async function runAuditRelayCycle({
  db,
  locker,
  client,
  logger,
  metrics,
  now = new Date(),
  batchSize,
  backoffBaseMs,
  backoffMaxMs,
  alertOldestPendingMinutes
}) {
  const idle = { skipped: true, delivered: 0, failed: 0, alert: false }

  let lock
  try {
    lock = await acquireLock(locker, AUDIT_RELAY_LOCK_RESOURCE, logger)
  } catch (error) {
    logError({
      journey: 'AUDIT',
      entity: 'AUDIT-OUTBOX',
      fn: 'runAuditRelayCycle',
      message: 'LOCK-FAILURE',
      error,
      logger
    })
    return idle
  }
  if (!lock) {
    logDebug({
      journey: 'AUDIT',
      entity: 'AUDIT-OUTBOX',
      fn: 'runAuditRelayCycle',
      message: 'SKIPPED',
      data: { reason: 'lock-held-elsewhere' },
      logger
    })
    return idle
  }

  try {
    const summary = client.available
      ? await drain({
          db,
          client,
          now,
          batchSize,
          backoff: { backoffBaseMs, backoffMaxMs }
        })
      : { delivered: 0, failed: 0 }
    const stats = await readAuditOutboxStats(db, new Date())
    const alert = reportStats({
      stats,
      logger,
      metrics,
      alertOldestPendingMinutes,
      summary
    })

    logDebug({
      journey: 'AUDIT',
      entity: 'AUDIT-OUTBOX',
      fn: 'runAuditRelayCycle',
      message: 'SUCCESS',
      data: { delivered: summary.delivered, failed: summary.failed, alert },
      logger
    })
    return { skipped: false, ...summary, alert }
  } catch (error) {
    logError({
      journey: 'AUDIT',
      entity: 'AUDIT-OUTBOX',
      fn: 'runAuditRelayCycle',
      message: 'FAILURE',
      error,
      logger
    })
    return { ...idle, skipped: false }
  } finally {
    await lock.free().catch(() => {})
  }
}
