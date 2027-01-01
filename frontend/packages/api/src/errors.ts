import type { paths } from './schema';

/**
 * The error body every backend route documents, taken from the generated schema. Its `code` union
 * is the backend's own list, so a new backend code shows up here after `npm run api:generate`.
 */
type ErrorResponse =
  paths['/api/auth/login']['post']['responses'][401]['content']['application/json'];

/** Every code the backend can answer with. */
export type BackendErrorCode = ErrorResponse['error']['code'];

/** Codes this package makes up itself when there is no usable answer from the backend. */
export type ClientErrorCode = 'NETWORK_ERROR' | 'UNKNOWN_ERROR';

export type ErrorCode = BackendErrorCode | ClientErrorCode;

/**
 * One short sentence per code, for people rather than for logs. `Record<ErrorCode, string>` makes
 * the compiler fail when the backend adds a code and this table does not cover it yet.
 * Branch on the code, never on the backend's `message`.
 */
const ERROR_MESSAGES: Record<ErrorCode, string> = {
  // 400
  VALIDATION_FAILED: 'Some of the details are not valid. Check them and try again.',
  IDEMPOTENCY_KEY_REQUIRED: 'That request could not be sent safely. Please try again.',
  BAD_REQUEST: 'That request was not understood. Please try again.',
  // 401
  UNAUTHENTICATED: 'Please sign in to continue.',
  INVALID_CREDENTIALS: 'The email or the password is not right.',
  INVALID_SIGNATURE: 'That request could not be verified.',
  WEBHOOK_TIMESTAMP_OUT_OF_RANGE: 'That request has expired. Please try again.',
  // 403, 404
  FORBIDDEN: 'You do not have permission to do that.',
  NOT_FOUND: 'We could not find what you were looking for.',
  // 409
  INVALID_TRANSITION:
    'That step is no longer possible for this order. It may have just changed, so check its latest status.',
  PAYMENT_REQUIRED: 'This order has to be paid for first.',
  RIDER_NOT_ASSIGNED: 'This order is not assigned to this rider.',
  OFFER_EXPIRED: 'This offer has expired.',
  OFFER_NOT_PENDING: 'This offer has already been answered.',
  RESTAURANT_CLOSED: 'This restaurant is closed right now and is not taking orders.',
  RIDER_AT_CAPACITY: 'This rider is already carrying as many orders as they can.',
  ORDER_ALREADY_ASSIGNED: 'Another rider has already taken this order.',
  CONFLICT: 'That changed while you were working on it. Refresh and try again.',
  EMAIL_ALREADY_REGISTERED: 'An account with this email already exists. Try signing in instead.',
  // 413, 422, 429
  PAYLOAD_TOO_LARGE: 'That is too large to send.',
  IDEMPOTENCY_KEY_REUSED: 'That request was already sent with different details. Start again.',
  RATE_LIMITED: 'Too many requests. Please wait a moment and try again.',
  // 5xx
  INTERNAL_ERROR: 'Something went wrong on our side. Please try again.',
  SERVICE_UNAVAILABLE: 'The service is busy or down for a moment. Please try again shortly.',
  // made up here
  NETWORK_ERROR: 'Could not reach the server. Check your connection and try again.',
  UNKNOWN_ERROR: 'Something went wrong. Please try again.',
};

/** All the codes this package knows, backend and client side. */
export const ERROR_CODES = Object.keys(ERROR_MESSAGES) as ErrorCode[];

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && Object.hasOwn(ERROR_MESSAGES, value);
}

/** The sentence to show a person for a code. A code this build does not know gets a generic one. */
export function errorMessage(code: string): string {
  return isErrorCode(code) ? ERROR_MESSAGES[code] : ERROR_MESSAGES.UNKNOWN_ERROR;
}

export interface FieldError {
  field: string;
  message: string;
}

export interface ApiErrorInit {
  code: ErrorCode;
  /** The backend's own text (English, meant for developers). Use `userMessage` for the screen. */
  message: string;
  status: number;
  details?: Record<string, unknown> | null;
  request_id?: string | null;
  retryAfterSeconds?: number | null;
}

/**
 * What every failed call throws. `status` is 0 when no answer came back at all. The property names
 * `code`, `message`, `details` and `request_id` are the backend's own, so `console.log(error)` and
 * the backend's logs line up.
 */
export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: number;
  readonly details: Record<string, unknown> | null;
  readonly request_id: string | null;
  /** From `details.retry_after_seconds`, or the `Retry-After` header. Set on 429s. */
  readonly retryAfterSeconds: number | null;

  constructor(init: ApiErrorInit) {
    super(init.message);
    this.name = 'ApiError';
    this.code = init.code;
    this.status = init.status;
    this.details = init.details ?? null;
    this.request_id = init.request_id ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
  }

  /** The sentence to show a person. A 429 says how long to wait when the backend told us. */
  get userMessage(): string {
    if (this.code === 'RATE_LIMITED' && this.retryAfterSeconds !== null) {
      const s = this.retryAfterSeconds;
      return `Too many requests. Try again in ${s} ${s === 1 ? 'second' : 'seconds'}.`;
    }
    return errorMessage(this.code);
  }

  /** Per-field problems of a VALIDATION_FAILED, for showing next to form inputs. */
  get fieldErrors(): FieldError[] {
    const list = this.details?.errors;
    if (!Array.isArray(list)) return [];
    return list.filter(
      (item): item is FieldError =>
        isRecord(item) && typeof item.field === 'string' && typeof item.message === 'string',
    );
  }
}

/**
 * True for an ApiError. The `name` check keeps it working when a second copy of this module is
 * loaded (a server bundle and a client bundle each get their own class).
 */
export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError || (error instanceof Error && error.name === 'ApiError');
}

/** The part of `Headers` that error parsing reads. */
export interface HeaderReader {
  get(name: string): string | null;
}

/**
 * Builds an ApiError from a failed response. `body` is whatever the client parsed: the backend's
 * `{ error: { code, message, details, request_id } }`, or anything else a proxy or a crash
 * produced (HTML, plain text, nothing). A body that is not ours still gives a sensible code,
 * taken from the status, so screens never have to handle a missing one.
 */
export function parseApiError(status: number, body: unknown, headers?: HeaderReader): ApiError {
  const error = isRecord(body) && isRecord(body.error) ? body.error : null;

  const code = isErrorCode(error?.code) ? error.code : codeForStatus(status);
  const message =
    typeof error?.message === 'string' && error.message !== '' ? error.message : `HTTP ${status}`;
  const details = isRecord(error?.details) ? error.details : null;
  const request_id =
    typeof error?.request_id === 'string'
      ? error.request_id
      : (headers?.get('x-request-id') ?? null);

  return new ApiError({
    code,
    message,
    status,
    details,
    request_id,
    retryAfterSeconds: retryAfterSeconds(details, headers),
  });
}

/** The code to use when the body did not carry one we know. */
function codeForStatus(status: number): ErrorCode {
  switch (status) {
    case 400:
      return 'BAD_REQUEST';
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 413:
      return 'PAYLOAD_TOO_LARGE';
    case 429:
      return 'RATE_LIMITED';
    case 503:
      return 'SERVICE_UNAVAILABLE';
    default:
      return status >= 500 ? 'INTERNAL_ERROR' : 'UNKNOWN_ERROR';
  }
}

function retryAfterSeconds(
  details: Record<string, unknown> | null,
  headers: HeaderReader | undefined,
): number | null {
  const fromBody = details?.retry_after_seconds;
  if (typeof fromBody === 'number' && Number.isFinite(fromBody) && fromBody >= 0) return fromBody;

  // The header is a number of seconds here. An HTTP date (which the standard also allows) is ignored.
  const header = headers?.get('retry-after');
  if (header) {
    const seconds = Number(header);
    if (Number.isFinite(seconds) && seconds >= 0) return seconds;
  }
  return null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
