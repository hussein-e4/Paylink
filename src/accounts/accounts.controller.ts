import { Body, Controller, Get, Headers, Param, Post, BadRequestException } from '@nestjs/common';
import { AccountsService } from './accounts.service';
import { RegisterAccountDto, TopupWalletDto, UpgradeAccountDto } from './accounts.dto';

@Controller()
export class AccountsController {
  constructor(private readonly accountsService: AccountsService) {}

  @Post('accounts/register')
  register(@Body() dto: RegisterAccountDto) {
    return this.accountsService.register(dto);
  }

  @Post('accounts/:id/upgrade')
  upgrade(@Param('id') id: string, @Body() dto: UpgradeAccountDto) {
    return this.accountsService.upgrade(id, dto);
  }

  @Post('wallets/:id/topup')
  topup(
    @Param('id') id: string,
    @Headers('idempotency-key') idempotencyKey: string,
    @Body() dto: TopupWalletDto,
  ) {
    if (!idempotencyKey) {
      throw new BadRequestException('Idempotency-Key header is required');
    }
    return this.accountsService.topup(id, idempotencyKey, dto);
  }

  @Get('wallets/:id/statement')
  statement(@Param('id') id: string) {
    return this.accountsService.statement(id);
  }
}
