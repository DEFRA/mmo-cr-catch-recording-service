import { createHash } from 'node:crypto'

import {
  S3Client,
  PutObjectCommand,
  GetObjectCommand,
  HeadObjectCommand
} from '@aws-sdk/client-s3'

import { logDebug, logError } from '#/common/helpers/logging/trace-log.js'

import {
  artifactWriteFailedError,
  artifactVerificationFailedError,
  artifactIntegrityConflictError,
  artifactNotFoundError,
  artifactRetrievalFailedError
} from './artifact-errors.js'

const LOG_JOURNEY = 'ARTIFACT'
const LOG_ENTITY = 'SUBMISSION-ARTIFACT'
const SUCCESS = 'SUCCESS'
const FAILURE = 'FAILURE'

/**
 * The one approved S3-compatible storage adapter. The only file in this module that imports the AWS
 * SDK - `catch-artifact.js` (the framework-neutral `CatchArtifact` port) depends only on the small
 * `{ commitArtifact, retrieveArtifact }` interface this file builds, never on the SDK directly
 * (`architecture-boundary.test.js` enforces this).
 *
 * Immutability mechanism (the approved local-development substitute, documented as such -
 * `docs/configuration-decisions.md`): neither the local `floci` emulator nor every S3-compatible target
 * is guaranteed to support conditional ("create-only") writes, so a committed artifact's immutability is
 * enforced here by a pre-write existence check plus a checksum comparison - a byte-identical pre-existing
 * object is treated as an idempotent, safe no-op reuse (supporting Step 34's deterministic submission
 * recovery); a mismatching pre-existing object is rejected as a safe integrity failure. This is not a
 * substitute for true distributed-transaction safety and is not claimed as one.
 */

function sha256Hex(body) {
  return createHash('sha256').update(body).digest('hex')
}

async function streamToBuffer(body) {
  if (Buffer.isBuffer(body)) {
    return body
  }

  if (typeof body.transformToByteArray === 'function') {
    return Buffer.from(await body.transformToByteArray())
  }

  const chunks = []
  for await (const chunk of body) {
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

const HTTP_STATUS_NOT_FOUND = 404

function isNotFoundError(error) {
  return (
    error?.name === 'NotFound' ||
    error?.name === 'NoSuchKey' ||
    error?.$metadata?.httpStatusCode === HTTP_STATUS_NOT_FOUND
  )
}

async function headObject({ client, bucketName, key }) {
  try {
    return await client.send(
      new HeadObjectCommand({ Bucket: bucketName, Key: key })
    )
  } catch (error) {
    if (isNotFoundError(error)) {
      return null
    }
    throw artifactRetrievalFailedError(error)
  }
}

/**
 * Writes an artifact at its deterministic key, verifying the write afterwards. Never overwrites a
 * committed artifact with different content - see the module-level immutability note above. Extracted
 * from `buildS3CatchArtifactStore` (below) to keep that factory's own length within the approved bound.
 *
 * @param {{ client: import('@aws-sdk/client-s3').S3Client, bucketName: string, key: string,
 *   body: Buffer, contentType: string }} input
 * @returns {Promise<{ key: string, checksum: string, contentLength: number, contentType: string,
 *   reused: boolean }>}
 */
async function commitArtifactToS3({
  client,
  bucketName,
  key,
  body,
  contentType
}) {
  const checksum = sha256Hex(body)
  const existing = await headObject({ client, bucketName, key })

  if (existing) {
    const existingChecksum = existing.Metadata?.sha256
    if (existingChecksum && existingChecksum === checksum) {
      return {
        key,
        checksum,
        contentLength: body.length,
        contentType,
        reused: true
      }
    }
    throw artifactIntegrityConflictError()
  }

  try {
    await client.send(
      new PutObjectCommand({
        Bucket: bucketName,
        Key: key,
        Body: body,
        ContentType: contentType,
        Metadata: { sha256: checksum }
      })
    )
  } catch (error) {
    throw artifactWriteFailedError(error)
  }

  const verification = await headObject({ client, bucketName, key })
  if (!verification || Number(verification.ContentLength) !== body.length) {
    throw artifactVerificationFailedError()
  }

  return {
    key,
    checksum,
    contentLength: body.length,
    contentType,
    reused: false
  }
}

/**
 * Retrieves a committed artifact's exact stored bytes, verifying integrity against the checksum
 * recorded at write time. Extracted from `buildS3CatchArtifactStore` (below) to keep that factory's own
 * length within the approved bound.
 *
 * @param {{ client: import('@aws-sdk/client-s3').S3Client, bucketName: string, key: string }} input
 * @returns {Promise<{ body: Buffer, contentType: string, contentLength: number, checksum: string }>}
 */
async function retrieveArtifactFromS3({ client, bucketName, key }) {
  let response
  try {
    response = await client.send(
      new GetObjectCommand({ Bucket: bucketName, Key: key })
    )
  } catch (error) {
    if (isNotFoundError(error)) {
      throw artifactNotFoundError()
    }
    throw artifactRetrievalFailedError(error)
  }

  const body = await streamToBuffer(response.Body)
  const checksum = sha256Hex(body)
  const expectedChecksum = response.Metadata?.sha256

  if (expectedChecksum && expectedChecksum !== checksum) {
    throw artifactVerificationFailedError()
  }

  return {
    body,
    contentType: response.ContentType,
    contentLength: body.length,
    checksum
  }
}

/**
 * Builds the `CatchArtifact` storage-adapter interface against a real or injected `S3Client`. Accepting
 * an already-constructed client (rather than only a factory of connection options) keeps this function
 * directly unit-testable with a stub client, and keeps `createS3CatchArtifactStore` (below) the only
 * place connection options are ever read.
 *
 * @param {{ client: import('@aws-sdk/client-s3').S3Client, bucketName: string }} input
 */
export function buildS3CatchArtifactStore({ client, bucketName }) {
  return Object.freeze({
    commitArtifact: async ({ key, body, contentType }) => {
      try {
        const result = await commitArtifactToS3({
          client,
          bucketName,
          key,
          body,
          contentType
        })
        logDebug({
          journey: LOG_JOURNEY,
          entity: LOG_ENTITY,
          fn: 'commitArtifact',
          message: SUCCESS,
          data: {
            key,
            contentLength: result.contentLength,
            reused: result.reused
          }
        })
        return result
      } catch (error) {
        logError({
          journey: LOG_JOURNEY,
          entity: LOG_ENTITY,
          fn: 'commitArtifact',
          message: FAILURE,
          data: { key },
          error
        })
        throw error
      }
    },
    retrieveArtifact: async (key) => {
      try {
        const result = await retrieveArtifactFromS3({ client, bucketName, key })
        logDebug({
          journey: LOG_JOURNEY,
          entity: LOG_ENTITY,
          fn: 'retrieveArtifact',
          message: SUCCESS,
          data: { key, contentLength: result.contentLength }
        })
        return result
      } catch (error) {
        logError({
          journey: LOG_JOURNEY,
          entity: LOG_ENTITY,
          fn: 'retrieveArtifact',
          message: FAILURE,
          data: { key },
          error
        })
        throw error
      }
    }
  })
}

/**
 * Builds the production `CatchArtifact` storage adapter from approved configuration. No credential is
 * ever read or constructed here - the AWS SDK's own default credential provider chain is used
 * unchanged (env vars locally, an IAM task role in deployed CDP environments).
 *
 * @param {{ bucketName: string, region: string, endpoint?: string|null, forcePathStyle?: boolean }} options
 */
export function createS3CatchArtifactStore({
  bucketName,
  region,
  endpoint,
  forcePathStyle
}) {
  const client = new S3Client({
    region,
    ...(endpoint ? { endpoint, forcePathStyle: Boolean(forcePathStyle) } : {})
  })

  return buildS3CatchArtifactStore({ client, bucketName })
}
