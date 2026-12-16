import { ApplicationError } from '#/common/helpers/errors/application-error.js'

export function catchRecordNotFoundError() {
  return new ApplicationError({
    category: 'RESOURCE_NOT_FOUND',
    code: 'CATCH_RECORD_NOT_FOUND',
    message: 'The requested catch record could not be found.'
  })
}

export function submissionIneligibleError() {
  return new ApplicationError({
    category: 'INVALID_LIFECYCLE_TRANSITION',
    code: 'CATCH_RECORD_SUBMISSION_INELIGIBLE',
    message:
      'Only a never-submitted draft or an amended draft may be submitted.'
  })
}

export function submissionValidationError(issues) {
  return new ApplicationError({
    category: 'BUSINESS_VALIDATION_FAILURE',
    code: 'SUBMISSION_VALIDATION_FAILED',
    message: 'The catch record is not ready for submission.',
    details: issues
  })
}
