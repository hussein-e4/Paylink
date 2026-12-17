/** Biller integration settings, read from the environment (business rules 2.6). */
export interface BillerConfig {
  /** Live billers that do not answer in time leave the payment Unknown. */
  timeoutMs: number;
  /** Re-query delays for Unknown payments: after 1, 5 and 15 minutes. */
  retryDelaysMs: number[];
  /** How often the retry worker looks for due re-queries. */
  retryPollMs: number;
  retryWorkerEnabled: boolean;
  urls: Record<string, string>;
  /** Public base URL billers use to call PayLink back. */
  callbackBaseUrl: string;
}

const numberList = (text: string) => text.split(',').map((v) => Number(v.trim()));

export function billerConfigFromEnv(env: NodeJS.ProcessEnv = process.env): BillerConfig {
  return {
    timeoutMs: Number(env.BILLER_TIMEOUT_MS ?? 10_000),
    retryDelaysMs: numberList(env.BILLER_RETRY_DELAYS_MS ?? '60000,300000,900000'),
    retryPollMs: Number(env.BILLER_RETRY_POLL_MS ?? 15_000),
    retryWorkerEnabled: env.BILLER_RETRY_WORKER !== 'off',
    urls: {
      ELECTROCO: env.ELECTROCO_URL ?? 'http://localhost:4001',
      AQUACO: env.AQUACO_URL ?? 'http://localhost:4002',
      TOPUPNET: env.TOPUPNET_URL ?? 'http://localhost:4003',
    },
    callbackBaseUrl: env.PUBLIC_BASE_URL ?? 'http://localhost:3000',
  };
}
