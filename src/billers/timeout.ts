import { BillerTimeoutError } from './biller-adapter';

/**
 * Runs a biller call with a hard deadline. The signal tells the adapter to stop;
 * the race makes sure we stop waiting even if the adapter ignores it.
 */
export async function withTimeout<T>(
  ms: number,
  call: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const controller = new AbortController();
  let timer: NodeJS.Timeout | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      controller.abort();
      reject(new BillerTimeoutError(`Biller did not answer within ${ms} ms`));
    }, ms);
  });
  try {
    return await Promise.race([call(controller.signal), deadline]);
  } finally {
    clearTimeout(timer);
  }
}
