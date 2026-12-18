import { Body, Controller, Get, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { WalletService } from './wallet.service';

export class TopUpDto {
  @ApiProperty({ example: '500.00' }) amount!: string;
  @ApiPropertyOptional({ enum: ['card', 'agent_cash'], default: 'card' })
  fundingMethod?: 'card' | 'agent_cash';
}

@ApiTags('wallets')
@Controller('wallets')
export class WalletsController {
  constructor(private readonly wallets: WalletService) {}

  @Get(':id')
  @ApiOperation({ summary: 'View wallet available and held balance (FR-3)' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404 })
  balance(@Param('id') id: string) {
    return this.wallets.balance(id);
  }

  @Get(':id/transactions')
  @ApiOperation({ summary: 'View wallet ledger transaction history (FR-3)' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404 })
  transactions(@Param('id') id: string) {
    return this.wallets.transactions(id);
  }

  @Post(':id/topup')
  @HttpCode(200)
  @ApiOperation({ summary: 'Top up wallet via simulated card or agent cash (FR-4)' })
  @ApiHeader({ name: 'Idempotency-Key', required: false })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404 })
  async topUp(
    @Param('id') id: string,
    @Headers('idempotency-key') key: string | undefined,
    @Body() body: TopUpDto,
  ) {
    const moveKey = key ? `topup:${id}:${key}` : `topup:${id}:${crypto.randomUUID()}`;
    await this.wallets.topUp(id, body.amount, moveKey, body.fundingMethod ?? 'card');
    return this.wallets.balance(id);
  }
}
