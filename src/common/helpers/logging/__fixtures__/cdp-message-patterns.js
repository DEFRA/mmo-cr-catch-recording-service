/**
 * Test-only copy of the CDP log pipeline's `message` obfuscation patterns, verbatim from
 * https://github.com/DEFRA/cdp-libraries/blob/main/packages/cdp-log-pipeline/src/config/cdp-logs-pipeline.json
 * (an inline `(?i)` prefix is expressed as the `i` flag). Used only to prove the log structure tokens are never
 * masked by CDP; re-copy if CDP changes the pipeline. Not imported by runtime code.
 */
const SOURCES = [
  [
    String.raw`(?:^|\s)[A-Za-z0-9+_.-]+@(?:[A-Za-z0-9-]+\.){1,20}[A-Za-z]{2,24}(?=$|\s)`,
    'g'
  ],
  [
    String.raw`(password|Password|pass|PASSWORD)[=: ]*[a-zA-Z0-9\*\.!@#$%\^&()"\'\{\}\[\]\:;<>,\?\/\~_\+-=\|\-]{4,32}`,
    'g'
  ],
  ['(username|user|USER|USERNAME).{0,10}[A-Za-z0-9_.-]{2,24}', 'g'],
  [
    String.raw`\b(?:[A-Za-z0-9][A-Za-z0-9.'\- ]{1,80},\s*){1,20}[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}\b`,
    'gi'
  ],
  [
    String.raw`(card|credit_card|credit-card|card_number|visa|mastercard|CARD|CREDIT_CARD|VISA|MASTERCARD|Card|CardNumber).{0,5}(\d{4}[\s\-\.]?){3}\d{4}`,
    'g'
  ],
  [
    '(registration_number|registration-number|REGISTRATION_NUMBER|REGISTRATION-NUMBER|vehicle_registration|vehicle-registration|VEHICLE_REGISTRATION|VEHICLE-REGISTRATION|car_registration|car-registration|CAR_REGISTRATION|CAR-REGISTRATION|number_plate|NumberPlate|NUMBER_PLATE|NUMBER-PLATE).{0,5}([A-Z]{2}[0-9]{2}[A-Z]{3}|[a-z]{2}[0-9]{2}[a-z]{3})',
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
    '(surname|lastname|firstname|name|Surname|Lastname|Firstname|Name|FirstName|LastName|SURNAME|LASTNAME|FIRSTNAME|NAME).{0,10}[A-Za-z]{2,24}',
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
    '<[^>]*:?(FirstName|LastName|Name|Phone|Street|Address|PostalCode|eMail|firstname|lastname|name|phone|street|address|postalcode|email)[^>]*>([^<]+)</[^>]*>',
    'g'
  ]
]

/** @param {string} text */
export function cdpObfuscate(text) {
  return SOURCES.reduce(
    (current, [source, flags]) =>
      current.replace(new RegExp(source, flags), '******'),
    text
  )
}
