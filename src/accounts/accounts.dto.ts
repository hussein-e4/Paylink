export class RegisterAccountDto {
  loginIdentifier!: string;
  role?: 'customer' | 'agent' | 'support' | 'admin';
}

export class UpgradeAccountDto {
  verificationLevel!: 'basic' | 'verified';
}

export class TopupWalletDto {
  amount!: string;
  actorAccountId?: string;
}
