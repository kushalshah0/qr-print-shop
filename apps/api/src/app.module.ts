import { Controller, Get, Module } from '@nestjs/common';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { SentryGlobalFilter, SentryModule } from '@sentry/nestjs/setup';
import { ShopLimits, StreamLimits } from './common/shop-limits';
import { AgentAuthGuard } from './agent/agent-auth.guard';
import { AgentController } from './agent/agent.controller';
import { AgentGateway } from './agent/agent.gateway';
import { AgentsService } from './agent/agents.service';
import { PrintJobsService } from './agent/print-jobs.service';
import { AuthModule } from './auth/auth.module';
import { DomainErrorsFilter } from './common/domain-errors.filter';
import { InfraModule } from './infra/infra.module';
import { OrdersController } from './orders/orders.controller';
import { OrdersService } from './orders/orders.service';
import { ShopsController } from './shops/shops.controller';
import { config } from './config';
import { DevController } from './dev/dev.controller';
import { OrderTransitionsService } from './orders/order-transitions.service';
import { DashboardGateway } from './shop/dashboard.gateway';
import { ShopController } from './shop/shop.controller';
import { ShopOrdersService } from './shop/shop-orders.service';
import { ShopSettingsService } from './shop/shop-settings.service';
import { ReportsService } from './shop/reports.service';
import { PushController } from './push/push.controller';
import { PushService } from './push/push.service';
import { AdminAccountsService } from './admin/admin-accounts.service';
import { AdminAuthGuard } from './admin/admin-auth.guard';
import { AdminController } from './admin/admin.controller';
import { AdminShopsService } from './admin/admin-shops.service';
import { AdminStatsService } from './admin/admin-stats.service';

@Controller('health')
class HealthController {
  @Get()
  health() {
    return { ok: true };
  }
}

@Module({
  imports: [
    SentryModule.forRoot(),
    // Default per-IP limit for every route; busier or riskier routes set their own with @Throttle.
    ThrottlerModule.forRoot([{ name: 'default', ttl: 60_000, limit: 120 }]),
    InfraModule,
    AuthModule,
  ],
  controllers: [
    HealthController,
    PushController,
    ShopsController,
    OrdersController,
    ShopController,
    AgentController,
    AdminController,
    ...(config.devRoutes ? [DevController] : []),
  ],
  providers: [
    OrdersService,
    OrderTransitionsService,
    ShopOrdersService,
    ShopSettingsService,
    ReportsService,
    PushService,
    ShopLimits,
    StreamLimits,
    DashboardGateway,
    AgentsService,
    PrintJobsService,
    AgentAuthGuard,
    AgentGateway,
    AdminAuthGuard,
    AdminAccountsService,
    AdminShopsService,
    AdminStatsService,
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    // Reports unexpected (5xx) errors when SENTRY_DSN is set; must come before other filters.
    { provide: APP_FILTER, useClass: SentryGlobalFilter },
    { provide: APP_FILTER, useClass: DomainErrorsFilter },
  ],
})
export class AppModule {}
