import {
  ArgumentsHost, BadRequestException, Catch, ConflictException, HttpException,
  NotFoundException, ServiceUnavailableException,
} from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { DomainError } from './errors';

/** PostgreSQL error codes caused by bad input, not by a server fault. */
const PG_BAD_INPUT: Record<string, string> = {
  '22P02': 'Invalid identifier or number format',
  '23503': 'A referenced record does not exist',
};

/** Turns business errors into 4xx responses; anything else stays a 500. */
export function toHttpException(error: unknown): HttpException | null {
  if (error instanceof DomainError) {
    if (error.status === 404) return new NotFoundException(error.message);
    if (error.status === 409) return new ConflictException(error.message);
    if (error.status === 503) return new ServiceUnavailableException(error.message);
    return new BadRequestException(error.message);
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && PG_BAD_INPUT[code]) {
    return new BadRequestException(PG_BAD_INPUT[code]);
  }
  return null;
}

@Catch()
export class ApiExceptionFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost) {
    super.catch(toHttpException(exception) ?? exception, host);
  }
}
