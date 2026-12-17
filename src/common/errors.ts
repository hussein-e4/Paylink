/**
 * Business errors. They carry the HTTP status the API should answer with,
 * so a rejected payment is a 400 with a clear reason instead of a 500.
 */
export class DomainError extends Error {
  constructor(
    message: string,
    readonly status: 400 | 404 | 409 | 503 = 400,
  ) {
    super(message);
    this.name = new.target.name;
  }
}

/** A rule refused the request (limits, fraud, insufficient funds). */
export class RejectedError extends DomainError {
  constructor(message: string) {
    super(message, 400);
  }
}

/** A referenced account, wallet, service or payment does not exist. */
export class NotFoundError extends DomainError {
  constructor(message: string) {
    super(message, 404);
  }
}

/** The request conflicts with the current state (reused key, illegal transition). */
export class ConflictError extends DomainError {
  constructor(message: string) {
    super(message, 409);
  }
}

/** A biller could not be reached for an inquiry; no money was moved. */
export class UnavailableError extends DomainError {
  constructor(message: string) {
    super(message, 503);
  }
}
