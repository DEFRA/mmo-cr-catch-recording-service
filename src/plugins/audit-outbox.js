import { configureAuditOutbox } from '#/catch-recording/persistence/audit-outbox-persistence.js'
import { createAuditDeliveryClient } from '#/catch-recording/audit/audit-delivery-client.js'
import { runAuditRelayCycle } from '#/catch-recording/audit/audit-relay.js'
import { logInfo, logWarn } from '#/common/helpers/logging/trace-log.js'

/**
 * Switches audit emission on (`AUDIT_OUTBOX_ENABLED`) and runs the outbox relay (Admin UI Support F-10).
 *
 * While disabled - the default - nothing is written and no timer is started. While enabled the outbox is
 * written regardless; the relay only delivers when the User Profile Service base URL and service token are
 * also configured, otherwise events stay safely queued and a warning says delivery is off. Register after
 * `mongodb` (it needs `server.db` and `server.locker`) and `metrics`.
 */
export const auditOutbox = {
  plugin: {
    name: 'audit-outbox',
    once: true,
    register: (server, options) => {
      const { audit, userProfile, fetchFn } = options
      configureAuditOutbox({
        enabled: audit.outboxEnabled,
        logger: server.logger
      })

      if (!audit.outboxEnabled) {
        logInfo({
          journey: 'SERVICE-LIFECYCLE',
          entity: 'AUDIT-OUTBOX',
          fn: 'register',
          message: 'DISABLED',
          data: 'audit outbox disabled: no audit events are emitted',
          logger: server.logger
        })
        return
      }

      const client = createAuditDeliveryClient({
        baseUrl: userProfile.baseUrl,
        token: userProfile.serviceToken,
        timeoutMs: audit.relayRequestTimeoutMs,
        fetchFn
      })
      if (!client.available) {
        logWarn({
          journey: 'SERVICE-LIFECYCLE',
          entity: 'AUDIT-OUTBOX',
          fn: 'register',
          message: 'DELIVERY-OFF',
          data: 'audit outbox enabled but the User Profile Service URL or token is not set: audit events are queued, none are delivered',
          logger: server.logger
        })
      }

      let running = false
      const cycle = async () => {
        if (running) {
          return
        }
        running = true
        try {
          await runAuditRelayCycle({
            db: server.db,
            locker: server.locker,
            client,
            logger: server.logger,
            metrics: server.metrics,
            batchSize: audit.relayBatchSize,
            backoffBaseMs: audit.relayBackoffBaseMs,
            backoffMaxMs: audit.relayBackoffMaxMs,
            alertOldestPendingMinutes: audit.alertOldestPendingMinutes
          })
        } finally {
          running = false
        }
      }

      const timer = setInterval(cycle, audit.relayPollIntervalMs)
      timer.unref()
      server.events.on('stop', () => clearInterval(timer))
    }
  }
}
