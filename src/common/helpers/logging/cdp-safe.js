/**
 * Makes a log message safe from the CDP log pipeline's `message` obfuscation, so nothing we log is replaced by
 * `******` in OpenSearch. See ADR 0009.
 *
 * The patterns are a verbatim copy of the `message` obfuscation patterns in
 * https://github.com/DEFRA/cdp-libraries/blob/main/packages/cdp-log-pipeline/src/config/cdp-logs-pipeline.json
 * (an inline `(?i)` prefix is expressed as the `i` flag). Keep them in sync when CDP changes them.
 */
const CDP_MESSAGE_PATTERN_SOURCES = [
  [
    String.raw`(?:^|\s)[A-Za-z0-9+_.-]+@(?:[A-Za-z0-9-]+\.){1,20}[A-Za-z]{2,24}(?=$|\s)`,
    'g'
  ],
  [
    String.raw`(password|Password|pass|PASSWORD)[=: ]*[a-zA-Z0-9\*\.!@#$%\^&()"\'\{\}\[\]\:;<>,\?\/\~_\+-=\|\-]{4,32}`,
    'g'
  ],
  [String.raw`(username|user|USER|USERNAME).{0,10}[A-Za-z0-9_.-]{2,24}`, 'g'],
  [
    String.raw`\b(?:[A-Za-z0-9][A-Za-z0-9.'\- ]{1,80},\s*){1,20}[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b`,
    'gi'
  ],
  [
    String.raw`(card|credit_card|credit-card|card_number|visa|mastercard|CARD|CREDIT_CARD|VISA|MASTERCARD|Card|CardNumber).{0,5}(\d{4}[\s\-\.]?){3}\d{4}`,
    'g'
  ],
  [
    String.raw`(registration_number|registration-number|REGISTRATION_NUMBER|REGISTRATION-NUMBER|vehicle_registration|vehicle-registration|VEHICLE_REGISTRATION|VEHICLE-REGISTRATION|car_registration|car-registration|CAR_REGISTRATION|CAR-REGISTRATION|number_plate|NumberPlate|NUMBER_PLATE|NUMBER-PLATE).{0,5}([A-Z]{2}[0-9]{2}[A-Z]{3}|[a-z]{2}[0-9]{2}[a-z]{3})`,
    'g'
  ],
  [String.raw`\b0[1-9][0-9]{9,10}\b`, 'g'],
  [String.raw`\+44\s?7\d{3}\s?\d{6}\b`, 'g'],
  [
    String.raw`(drivinglicense|driving_license|driving|DRIVING_LICENSE|DrivingLicense).{0,10}[\w9]{5}\d{6}[\w]{2}\d{1}[\w]{2}`,
    'g'
  ],
  [
    String.raw`(passport|Passport|PASSPORT|passport_number|PASSPORT_NUMBER).{0,10}\d{9}`,
    'g'
  ],
  [
    String.raw`(surname|lastname|firstname|name|Surname|Lastname|Firstname|Name|FirstName|LastName|SURNAME|LASTNAME|FIRSTNAME|NAME).{0,10}[A-Za-z]{2,24}`,
    'g'
  ],
  [String.raw`(street|Street|STREET).{0,10}?[A-Za-z0-9\s,.-]{3,50}`, 'g'],
  [String.raw`(address|Address|ADDRESS).{0,10}?[A-Za-z0-9\s,.-]{5,100}`, 'g'],
  [
    String.raw`(postalcode|PostalCode|Postcode|PostCode|postal_code|POSTAL_CODE|POSTALCODE|postcode|POSTCODE).{0,10}[A-Z0-9\s]{3,10}`,
    'g'
  ],
  [
    String.raw`(birth|birthdate|birthday|dob|born|Born|DOB|Dob|DoB)\W+(?:\w+\W+){0,5}?(?<REDACT>(\d{4}|\d{1,2})[\/\-]\d{1,2}[\/\-](\d{4}|\d{1,2}))`,
    'g'
  ],
  [
    String.raw`<[^>]*:?(FirstName|LastName|Name|Phone|Street|Address|PostalCode|eMail|firstname|lastname|name|phone|street|address|postalcode|email)[^>]*>([^<]+)</[^>]*>`,
    'g'
  ]
]

export const CDP_MESSAGE_PATTERNS = CDP_MESSAGE_PATTERN_SOURCES.map(
  ([source, flags]) => new RegExp(source, flags)
)

// The CDP patterns triggered by our own vocabulary (e.g. USER-PROFILE, USER_CREATED, databaseName, "the user is").
// Every other pattern (password, card, registration, driving licence, passport, birth, tagged PII) is left for CDP.
const VOCABULARY_PATTERNS = CDP_MESSAGE_PATTERNS.filter((pattern) =>
  /^\((username|surname|street|address|postalcode)\|/.test(pattern.source)
)

// Bounded quantifiers keep the match linear (no super-linear backtracking).
const EMAIL = /[\w+.-]{1,64}@[\w-]{1,63}\.[\w.-]{1,253}/g
const UK_PHONES = [/\b0[1-9]\d{9,10}\b/g, /\+44\s?7\d{3}\s?\d{6}\b/g]
const IDENTIFIER_CHAR = /[A-Za-z0-9_-]/
const KEY_VALUE_FOLLOWS = /^["']?\s*[=:]/
const MAX_PASSES = 5

export const REDACTED_EMAIL = 'REDACTED-EMAIL'
export const REDACTED_PHONE = 'REDACTED-PHONE'

/** @param {string} text */
export function redactEmails(text) {
  return text.replace(EMAIL, REDACTED_EMAIL)
}

// Keeps the first letter and drops the remaining vowels: user -> usr, NAME -> NM, address -> addrss.
function devowel(word) {
  return word[0] + word.slice(1).replace(/[aeiou]/gi, '')
}

// A standalone keyword followed by `=`/`:` (user=jsmith, "name":"Jane", user:pass@) looks like personal data,
// so it is left for CDP to mask; a keyword inside an identifier or ordinary text is our vocabulary.
function neutralise(match, keyword, offset, whole) {
  const start = offset + match.indexOf(keyword)
  const end = start + keyword.length
  const joined =
    IDENTIFIER_CHAR.test(whole.charAt(start - 1)) ||
    IDENTIFIER_CHAR.test(whole.charAt(end))
  if (!joined && KEY_VALUE_FOLLOWS.test(whole.slice(end))) {
    return match
  }
  return match.replace(keyword, devowel(keyword))
}

/**
 * Keeps our log vocabulary readable in CDP OpenSearch: emails and UK phone numbers are redacted in the app, and a
 * trigger keyword that CDP would mask together with the text after it loses its vowels (USER-PROFILE ->
 * USR-PROFILE). Genuinely sensitive patterns are untouched, so CDP still masks them.
 *
 * @param {string} text
 * @returns {string}
 */
export function toCdpSafe(text) {
  let safe = UK_PHONES.reduce(
    (current, phone) => current.replace(phone, REDACTED_PHONE),
    redactEmails(text)
  )
  for (let pass = 0; pass < MAX_PASSES; pass++) {
    const next = VOCABULARY_PATTERNS.reduce(
      (current, pattern) => current.replace(pattern, neutralise),
      safe
    )
    if (next === safe) {
      break
    }
    safe = next
  }
  return safe
}
