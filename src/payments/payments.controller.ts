import {
  BadRequestException, Body, Controller, Get, Headers, NotFoundException, Param, Post,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PaymentService } from './payment.service';
import { PaymentRequestDto } from './payments.dto';

@ApiTags('payments')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly payments: PaymentService) {}

  @Post()
  @ApiOperation({ summary: 'Pay a bill from a wallet. Repeat with the same key to get the same result.' })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiResponse({ status: 201, description: 'Payment created or returned from an earlier call' })
  @ApiResponse({ status: 400, description: 'Missing key, or limit/fraud rule rejected the payment' })
  initiate(
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: PaymentRequestDto,
  ) {
    if (!key) throw new BadRequestException('Idempotency-Key header is required');
    return this.payments.initiate(key, body);
  }

  @Get(':reference')
  @ApiOperation({ summary: 'Get a payment and its current status by reference' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404, description: 'No payment with this reference' })
  async get(@Param('reference') reference: string) {
    const payment = await this.payments.findByReference(reference);
    if (!payment) throw new NotFoundException('Payment not found');
    return payment;
  }
}
