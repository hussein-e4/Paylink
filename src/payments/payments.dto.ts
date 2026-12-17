import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { PaymentRequest } from './payment.service';

export class PaymentRequestDto implements PaymentRequest {
  @ApiProperty({ format: 'uuid' }) initiatorAccountId!: string;
  @ApiProperty({ format: 'uuid' }) payerWalletId!: string;
  @ApiProperty({ format: 'uuid' }) billerServiceId!: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) serviceInputs!: Record<string, unknown>;
  @ApiProperty({ example: '350.00', description: 'Bill amount in EGP, as a decimal string' }) amount!: string;
}

export class InquireRequestDto {
  @ApiProperty({ format: 'uuid' }) billerServiceId!: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) serviceInputs!: Record<string, unknown>;
  @ApiPropertyOptional({ example: '50.00', description: 'Chosen amount for services without a fixed bill (e.g. mobile top-up)' })
  amount?: string;
}
