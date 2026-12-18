import {
  BadRequestException, Body, Controller, Get, Headers, HttpCode, Param, Post,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { PaymentProcessor } from './payment-processor';
import { InquireRequestDto, PaymentRequestDto } from './payments.dto';

@ApiTags('payments')
@Controller('payments')
export class PaymentsController {
  constructor(private readonly processor: PaymentProcessor) {}

  @Post('inquire')
  @HttpCode(200)
  @ApiOperation({ summary: 'Inquire a bill from its biller and see amount, fee and total before paying' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 400, description: 'Invalid inputs or unknown biller account' })
  @ApiResponse({ status: 503, description: 'Biller is unavailable' })
  inquire(@Body() body: InquireRequestDto) {
    return this.processor.inquire(body.billerServiceId, body.serviceInputs ?? {}, body.amount);
  }

  @Post()
  @ApiOperation({ summary: 'Pay a bill from a wallet. Repeat with the same key to get the same result.' })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiResponse({ status: 201, description: 'Payment processed (Completed, Failed/Refunded, SentToBiller, or Unknown)' })
  @ApiResponse({ status: 400, description: 'Missing key, invalid input, or limit/fraud rule rejected the payment' })
  @ApiResponse({ status: 404, description: 'Account, wallet, or biller service not found' })
  @ApiResponse({ status: 409, description: 'Idempotency key reused with a different request' })
  initiate(
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: PaymentRequestDto,
  ) {
    if (!key) throw new BadRequestException('Idempotency-Key header is required');
    return this.processor.pay(key, body);
  }

  @Get(':reference')
  @ApiOperation({ summary: 'Get a payment and its current status by reference' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404, description: 'No payment with this reference' })
  get(@Param('reference') reference: string) {
    return this.processor.view(reference);
  }

  @Get(':reference/history')
  @ApiOperation({ summary: 'Support search: view a payment and its full status and biller history (FR-20)' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404, description: 'No payment with this reference' })
  history(@Param('reference') reference: string) {
    return this.processor.supportView(reference);
  }

  @Post(':reference/requery')
  @HttpCode(200)
  @ApiOperation({ summary: 'Re-query an Unknown payment with its biller' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404, description: 'No payment with this reference' })
  async requery(@Param('reference') reference: string) {
    await this.processor.requery(reference);
    return this.processor.view(reference);
  }
}
