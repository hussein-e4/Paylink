import { Controller, Get } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

@ApiTags('health')
@Controller()
export class AppController {
  @Get('health')
  @ApiOperation({ summary: 'Application liveness check' })
  @ApiResponse({ status: 200 })
  health() {
    return { status: 'ok' };
  }
}
