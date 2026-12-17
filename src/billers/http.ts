import {
  BillerInputError, BillerProtocolError, BillerTimeoutError, BillerUnreachableError,
} from './biller-adapter';

const UNREACHABLE = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH']);

export interface HttpReply {
  status: number;
  body: string;
}

/**
 * fetch with the errors a payment flow cares about:
 * unreachable (never sent), timeout (unknown) and protocol (unknown).
 */
export async function httpCall(
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string },
  signal: AbortSignal,
): Promise<HttpReply> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, signal });
  } catch (error) {
    if (signal.aborted) throw new BillerTimeoutError(`No answer from ${url}`);
    const code = (error as { cause?: { code?: string } }).cause?.code;
    if (code && UNREACHABLE.has(code)) throw new BillerUnreachableError(`${url}: ${code}`);
    throw new BillerProtocolError(`${url}: ${(error as Error).message}`);
  }
  let body: string;
  try {
    body = await res.text();
  } catch {
    if (signal.aborted) throw new BillerTimeoutError(`No answer from ${url}`);
    throw new BillerProtocolError(`${url}: body could not be read`);
  }
  if (res.status >= 500) throw new BillerProtocolError(`${url}: HTTP ${res.status}`);
  return { status: res.status, body };
}

export function parseJson<T>(reply: HttpReply): T {
  try {
    return JSON.parse(reply.body) as T;
  } catch {
    throw new BillerProtocolError(`Malformed JSON: ${reply.body.slice(0, 100)}`);
  }
}

/** Reads a required customer input as a non-empty string. */
export function requiredInput(inputs: Record<string, unknown>, name: string): string {
  const value = inputs[name];
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new BillerInputError(`${name} is required`);
  }
  const text = String(value).trim();
  if (!text) throw new BillerInputError(`${name} is required`);
  return text;
}
