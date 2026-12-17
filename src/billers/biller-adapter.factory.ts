import { NotFoundError } from '../common/errors';
import { AquaCoAdapter } from './aquaco/aquaco.adapter';
import { BillerAdapter } from './biller-adapter';
import { BillerConfig } from './biller.config';
import { ElectroCoAdapter } from './electroco/electroco.adapter';
import { TopUpNetAdapter } from './topupnet/topupnet.adapter';

export type AdapterBuilder = (config: BillerConfig) => BillerAdapter;

const url = (config: BillerConfig, code: string) => {
  const value = config.urls[code];
  if (!value) throw new Error(`No URL configured for biller ${code}`);
  return value;
};

/**
 * One builder per biller code. Adding a biller means adding an adapter folder
 * and one line here, plus its URL in configuration; nothing else changes.
 */
export const adapterBuilders: Record<string, AdapterBuilder> = {
  ELECTROCO: (c) => new ElectroCoAdapter(url(c, 'ELECTROCO')),
  AQUACO: (c) => new AquaCoAdapter(url(c, 'AQUACO')),
  TOPUPNET: (c) => new TopUpNetAdapter(
    url(c, 'TOPUPNET'), `${c.callbackBaseUrl}/billers/TOPUPNET/callback`),
};

/** Factory pattern: gives the payment flow the right adapter for a biller code. */
export class BillerAdapterFactory {
  private readonly cache = new Map<string, BillerAdapter>();

  constructor(
    private readonly config: BillerConfig,
    private readonly builders: Record<string, AdapterBuilder> = adapterBuilders,
  ) {}

  /** Builds a factory around ready-made adapters (tests, fakes). */
  static of(config: BillerConfig, adapters: BillerAdapter[]): BillerAdapterFactory {
    return new BillerAdapterFactory(
      config, Object.fromEntries(adapters.map((a) => [a.code, () => a])));
  }

  supports(code: string): boolean {
    return code in this.builders;
  }

  get(code: string): BillerAdapter {
    let adapter = this.cache.get(code);
    if (!adapter) {
      const build = this.builders[code];
      if (!build) throw new NotFoundError(`No integration for biller ${code}`);
      adapter = build(this.config);
      this.cache.set(code, adapter);
    }
    return adapter;
  }
}
