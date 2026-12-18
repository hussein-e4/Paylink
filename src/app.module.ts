import { Module } from '@nestjs/common';
import { APP_FILTER } from '@nestjs/core';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { ApiExceptionFilter } from './common/api-exception.filter';
import { PaymentsModule } from './payments/payments.module';
import { AccountsModule } from './accounts/accounts.module'; // Hazem Edits to import { ConfigModule } from '@nestjs/config'; for environment variables

@Module({
  imports: [PaymentsModule, AccountsModule],
  controllers: [AppController],
  providers: [
    AppService,
    { provide: APP_FILTER, useClass: ApiExceptionFilter },
  ],
})
export class AppModule {}
