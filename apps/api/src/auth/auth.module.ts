import { Global, Module } from '@nestjs/common';
import { JwtModule } from '@nestjs/jwt';
import { AuditService } from '../accounts/audit.service';
import { ShopStaffController } from '../accounts/shop-staff.controller';
import { ShopUsersService } from '../accounts/shop-users.service';
import { config } from '../config';
import { AuthController } from './auth.controller';
import { AuthService } from './auth.service';
import { SessionsService } from './sessions.service';
import { ShopAuthGuard } from './shop-auth.guard';

/** Logins: shop sign-in and sign-up, sessions, the shop's staff, and the activity log. */
@Global()
@Module({
  imports: [JwtModule.register({ secret: config.jwtSecret, signOptions: { expiresIn: '12h' } })],
  controllers: [AuthController, ShopStaffController],
  providers: [AuthService, ShopAuthGuard, SessionsService, AuditService, ShopUsersService],
  exports: [ShopAuthGuard, JwtModule, SessionsService, AuditService, ShopUsersService],
})
export class AuthModule {}
