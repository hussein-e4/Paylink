import { ApiProperty } from '@nestjs/swagger';
import { PaymentRequest } from './payment.service';

export class PaymentRequestDto implements PaymentRequest {
  @ApiProperty({ format: 'uuid' }) initiatorAccountId!: string;
  @ApiProperty({ format: 'uuid' }) payerWalletId!: string;
  @ApiProperty({ format: 'uuid' }) billerServiceId!: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) serviceInputs!: Record<string, unknown>;
  @ApiProperty({ example: '350.00', description: 'Bill amount in EGP, as a decimal string' }) amount!: string;
}
