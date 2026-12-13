import { CHANNELS } from './channel-policy.js'

/**
 * Pure presentation rules for lifecycle history (Admin UI Support F-5.4, F-6.2, F-6.3). Stored `eventType`
 * values are never renamed: the staff action codes are a read-layer mapping only.
 */

export const STAFF_ACTOR_FISHER_LABEL = 'MMO staff'

const CHANNEL_LABELS = Object.freeze({
  [CHANNELS.WEB]: 'Web',
  [CHANNELS.APP]: 'App',
  [CHANNELS.HELPLINE]: 'Helpline',
  [CHANNELS.AUTOMATED]: 'Automated service'
})

/**
 * The only stored event types the staff timeline shows; draft-editing detail is excluded (F-6.2).
 * Keyed by stored `eventType`.
 */
export const ADMIN_HISTORY_ACTIONS = Object.freeze({
  DRAFT_CREATED: 'TRIP_CREATED',
  SUBMITTED: 'TRIP_SUBMITTED',
  COMPLETED: 'TRIP_RECEIVED',
  EDIT_STARTED: 'TRIP_AMENDMENT_STARTED',
  RESUBMITTED: 'TRIP_AMENDED',
  NOTE_ADDED: 'TRIP_NOTE_ADDED'
})

export const ADMIN_VISIBLE_HISTORY_EVENT_TYPES = Object.freeze(
  Object.keys(ADMIN_HISTORY_ACTIONS)
)

/** @param {string|undefined} channel */
export function channelLabel(channel) {
  return CHANNEL_LABELS[channel] ?? null
}

/**
 * @param {{ eventType: string, channel?: string, metadata?: object }} event
 * @returns {string} the pre-rendered action text
 */
export function renderAdminActionText(event) {
  const metadata = event.metadata ?? {}

  switch (event.eventType) {
    case 'DRAFT_CREATED':
      return 'Trip created'
    case 'SUBMITTED': {
      const label = channelLabel(event.channel)
      return label ? `Trip submitted via ${label}` : 'Trip submitted'
    }
    case 'COMPLETED':
      return 'Trip received'
    case 'EDIT_STARTED':
      return 'Amendment started'
    case 'RESUBMITTED':
      return Number.isInteger(metadata.amendmentNumber) && metadata.reason
        ? `Amendment ${metadata.amendmentNumber}: ${metadata.reason}`
        : 'Trip amended'
    default:
      return 'Note added'
  }
}

/**
 * The staff-facing actor: the full snapshot, with a legacy event reading as the owner acting as themselves.
 *
 * @param {{ kind: string, id: string, displayName?: string|null, role?: string|null }} actor
 */
export function toAdminActor(actor) {
  return {
    kind: actor.kind,
    id: actor.id,
    displayName: actor.displayName ?? null,
    role: actor.role ?? null
  }
}

/**
 * The fisher-facing actor string. A staff action never exposes the staff member's identity (F-5.4);
 * every other actor keeps the existing `actor` string contract (the acting user's id).
 *
 * @param {{ actorUserId: string, actor?: { kind: string } }} event
 */
export function toFisherActor(event) {
  return event.actor?.kind === 'staff'
    ? STAFF_ACTOR_FISHER_LABEL
    : event.actorUserId
}
