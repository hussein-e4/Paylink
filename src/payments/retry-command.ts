/** Command pattern: encapsulates one re-query action for an Unknown payment. */
export interface RetryCommand {
  execute(): Promise<void>;
}

export interface RequeryTarget {
  requery(reference: string): Promise<void>;
}

export class RequeryPaymentCommand implements RetryCommand {
  constructor(
    readonly reference: string,
    private readonly target: RequeryTarget,
  ) {}

  execute(): Promise<void> {
    return this.target.requery(this.reference);
  }
}
