import {
  CDP_MESSAGE_PATTERNS,
  REDACTED_EMAIL,
  REDACTED_PHONE,
  redactEmails,
  toCdpSafe
} from './cdp-safe.js'

// Applies the CDP pipeline's `message` obfuscation exactly as OpenSearch ingestion does.
function cdpObfuscate(text) {
  return CDP_MESSAGE_PATTERNS.reduce(
    (current, pattern) => current.replace(pattern, '******'),
    text
  )
}

// Real messages from the services' test runs that CDP used to mask (ADR 0009 audit).
const VOCABULARY_MESSAGES = [
  '[USER-PROFILE][USER][listUsers][SUCCESS][{"count":0,"totalItems":0}]',
  '[USER-PROFILE-API][USER][amendUserHandler][FAILURE][Error][An If-Match header is required]',
  '[AUTHORIZATION][USER-ROLE-CACHE][getUserRoles][MISS]',
  '[AUTHORIZATION][CAPABILITY][authorize][ALLOWED][{"reason":"granted","userRoleCacheState":"refreshed","roleSource":"user-profile"}]',
  '[AUTHORIZATION][PROFILE-SERVICE][request][SUCCESS][{"operation":"user-roles","status":200}]',
  '[AUTHORIZATION][ACCESS-RESPONSE][onPreResponse][FAILURE][{"reason":"MISSING_USER_ID_CLAIM","statusCode":401}]',
  '[AUDIT][AUDIT-EVENT][recordAuditEvent][SUCCESS][{"action":"USER_INVITATION_ACCEPTED"}]',
  '[ROLE-LOOKUP][USER-ROLES][lookupRolesForPrincipal][FAILURE][Error][Mock user-role assignment data is invalid]',
  '[PROFILE][ACCOUNT][reactivateUser][FAILURE][Error][The user is not deactivated]',
  '[PROFILE][ACCOUNT][createUser][FAILURE][Error][This email address is already registered]',
  '[VESSEL-PROFILE][SKIPPERS][addSkipper][FAILURE][SKIPPER_NAME_REQUIRED][A skipper name is required.]',
  '[SERVICE-LIFECYCLE][MONGODB][register][SUCCESS][{"databaseName":"mmo-cr-catch-recording-service"}]',
  '[AUTHORIZATION][SERVICE-CREDENTIAL][requireServiceCapability][SUCCESS][{"capability":"user-profile.audit.write"}]',
  '[ADDRESS-LOOKUP][STREET][findPostcode][SUCCESS][{"usernameFormat":"short"}]'
]

describe('#toCdpSafe', () => {
  test.each(VOCABULARY_MESSAGES)(
    'Should leave nothing for CDP to mask in %s',
    (message) => {
      expect(cdpObfuscate(message)).not.toBe(message)

      const safe = toCdpSafe(message)

      expect(cdpObfuscate(safe)).toBe(safe)
    }
  )

  test('Should keep tokens readable by dropping only the trigger keyword vowels', () => {
    expect(toCdpSafe('[USER-PROFILE][USER][listUsers][SUCCESS]')).toBe(
      '[USR-PROFILE][USR][listUsers][SUCCESS]'
    )
    expect(toCdpSafe('[A][{"action":"USER_CREATED"}]')).toBe(
      '[A][{"action":"USR_CREATED"}]'
    )
    expect(toCdpSafe('[E][This email address is taken]')).toBe(
      '[E][This email addrss is taken]'
    )
  })

  test.each([
    '[CATCH-SUBMISSION][GBR-ABC123-161226-101500][CATCH-RECORD][submitCatchRecord][SUCCESS][{"submissionNumber":2}]',
    '[REQUEST-VALIDATION][REQUEST][failAction][FAILURE][{"errorType":"ValidationError","issueCount":1}]',
    ''
  ])('Should not change a message CDP leaves alone: %s', (message) => {
    expect(toCdpSafe(message)).toBe(message)
  })

  test('Should redact email addresses CDP misses when they are quoted', () => {
    const safe = toCdpSafe(
      '[X][E11000 dup key: { email: "jane.doe@example.com" }]'
    )

    expect(safe).toBe(`[X][E11000 dup key: { email: "${REDACTED_EMAIL}" }]`)
    expect(redactEmails('a jane@example.co.uk b')).toBe(`a ${REDACTED_EMAIL} b`)
  })

  test('Should redact UK phone numbers', () => {
    expect(toCdpSafe('[X][call 07700900123 or +44 7700 900123]')).toBe(
      `[X][call ${REDACTED_PHONE} or ${REDACTED_PHONE}]`
    )
  })

  test.each([
    '[X][user=jsmith]',
    '[X][{"name":"Jane Doe"}]',
    '[X][mongodb://user:pass@host/db failure]',
    '[X][password=secret123]',
    '[X][passport 123456789]'
  ])(
    'Should not defeat CDP masking of personal data or credentials: %s',
    (message) => {
      const safe = toCdpSafe(message)

      expect(safe).toBe(message)
      expect(cdpObfuscate(safe)).not.toBe(safe)
    }
  )
})
