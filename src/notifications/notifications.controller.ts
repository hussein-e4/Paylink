import { Controller, Get, HttpCode, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { NotificationService } from './notification.service';

@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationService) {}

  @Get()
  @ApiOperation({ summary: 'List notifications, optionally filtered by paymentReference or status' })
  @ApiQuery({ name: 'paymentReference', required: false })
  @ApiQuery({ name: 'status', required: false })
  @ApiResponse({ status: 200 })
  list(
    @Query('paymentReference') paymentReference?: string,
    @Query('status') status?: string,
  ) {
    return this.notifications.list({ paymentReference, status });
  }

  @Post('retry')
  @HttpCode(200)
  @ApiOperation({ summary: 'Retry due failed notifications immediately' })
  @ApiResponse({ status: 200 })
  async retryDue() {
    const processed = await this.notifications.retryDue();
    return { processed };
  }
}
