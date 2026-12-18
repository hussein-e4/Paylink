import { Body, Controller, Get, Param, Patch, Post } from '@nestjs/common';
import { ApiOperation, ApiProperty, ApiPropertyOptional, ApiResponse, ApiTags } from '@nestjs/swagger';
import { WalletService } from './wallet.service';

export class RegisterAccountDto {
  @ApiProperty({ example: 'sara@example.com' }) loginIdentifier!: string;
  @ApiPropertyOptional({ enum: ['customer', 'agent'], default: 'customer' })
  role?: 'customer' | 'agent';
}

export class BlockAccountDto {
  @ApiProperty() blocked!: boolean;
  @ApiPropertyOptional() reason?: string;
}

@ApiTags('accounts')
@Controller('accounts')
export class AccountsController {
  constructor(private readonly wallets: WalletService) {}

  @Post()
  @ApiOperation({ summary: 'Register a customer or agent account with basic verification level (FR-1)' })
  @ApiResponse({ status: 201 })
  @ApiResponse({ status: 409, description: 'Account already exists' })
  register(@Body() body: RegisterAccountDto) {
    return this.wallets.createAccount(body.loginIdentifier, body.role ?? 'customer');
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get account profile and verification level' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404 })
  get(@Param('id') id: string) {
    return this.wallets.getAccount(id);
  }

  @Patch(':id/verify')
  @ApiOperation({ summary: 'Upgrade an account to verified verification level (FR-2)' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404 })
  verify(@Param('id') id: string) {
    return this.wallets.upgradeVerification(id);
  }

  @Patch(':id/block')
  @ApiOperation({ summary: 'Support employee blocks or unblocks an account (FR-21)' })
  @ApiResponse({ status: 200 })
  @ApiResponse({ status: 404 })
  block(@Param('id') id: string, @Body() body: BlockAccountDto) {
    return this.wallets.setBlocked(id, body.blocked, body.reason);
  }
}
