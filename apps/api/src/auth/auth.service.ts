import { ConflictException, ForbiddenException, Injectable, UnauthorizedException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { checkPassword, DEFAULT_MIN_ORDER_PAISA, DEFAULT_RATES, DUMMY_PASSWORD_HASH, hashPassword, Prisma, type ShopUser } from '@qrprint/db';
import { normalizePhone, slugCandidates, slugError, TRIAL_DAYS, type ChangePasswordInput, type LoginInput, type SignupInput } from '@qrprint/shared';
import { AuditService } from '../accounts/audit.service';
import { ShopUsersService } from '../accounts/shop-users.service';
import { PrismaService } from '../infra/prisma.service';
import { SHOP_AUDIENCE, type ShopJwtPayload } from './auth.types';
import { shopStatusMessage } from './sessions.service';

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly users: ShopUsersService,
    private readonly audit: AuditService,
  ) {}

  private token(user: Pick<ShopUser, 'id' | 'shopId' | 'role' | 'tokenVersion'>): Promise<string> {
    const payload: ShopJwtPayload = { sub: user.id, shopId: user.shopId, role: user.role, v: user.tokenVersion };
    return this.jwt.signAsync(payload, { audience: SHOP_AUDIENCE });
  }

  async login(input: LoginInput) {
    const phone = normalizePhone(input.phone);
    const user = await this.prisma.db.shopUser.findUnique({ where: { phone }, include: { shop: true } });
    const ok = await checkPassword(input.password, user?.passwordHash ?? DUMMY_PASSWORD_HASH);
    if (!user || !ok) throw new UnauthorizedException('Wrong phone number or password.');
    // Only after the password is right, so these don't reveal which phones exist.
    const blocked = shopStatusMessage(user.shop.status, user.shop.statusReason);
    if (blocked) throw new ForbiddenException(blocked);
    if (user.disabledAt) throw new ForbiddenException('This login has been turned off. Ask the shop owner.');

    void this.prisma.db.shopUser.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } }).catch(() => undefined);
    return {
      accessToken: await this.token(user),
      mustChangePassword: user.mustChangePassword,
      user: { id: user.id, name: user.name, phone: user.phone, role: user.role },
      shop: { id: user.shop.id, slug: user.shop.slug, name: user.shop.name },
    };
  }

  /** Is this web address free? For the sign-up form's live check. */
  async slugAvailable(slug: string): Promise<{ available: boolean; message: string | null }> {
    const problem = slugError(slug);
    if (problem) return { available: false, message: problem };
    const taken = await this.prisma.db.shop.findUnique({ where: { slug }, select: { id: true } });
    return { available: !taken, message: taken ? 'That address is taken. Try adding your area, e.g. -baneshwor.' : null };
  }

  /**
   * Public sign-up: the shop waits as "pending" until an admin approves it. It starts with the
   * default prices, a trial plan from approval, and closed for orders.
   */
  async signup(input: SignupInput) {
    // The shop page address comes from the name; the owner can change it later in Settings.
    const candidates = slugCandidates(input.shopName);
    const [taken, phoneTaken] = await Promise.all([
      this.prisma.db.shop.findMany({ where: { slug: { in: candidates } }, select: { slug: true } }),
      this.prisma.db.shopUser.findUnique({ where: { phone: input.phone }, select: { id: true } }),
    ]);
    const used = new Set(taken.map((s) => s.slug));
    const slug = candidates.find((c) => !used.has(c)) ?? `${candidates[0]!.slice(0, 33)}-${Date.now().toString(36).slice(-6)}`;
    if (phoneTaken) throw new ConflictException('This phone number already has a login. Log in instead, or use another number.');

    const passwordHash = await hashPassword(input.password);
    try {
      const shop = await this.prisma.db.$transaction(async (tx) => {
        const shop = await tx.shop.create({
          data: { slug, name: input.shopName, address: input.address, phone: input.phone, status: 'pending', isOpen: false, plan: 'trial' },
        });
        await tx.priceRule.createMany({
          data: DEFAULT_RATES.map((r) => ({ shopId: shop.id, ...r, paperSize: 'A4' as const, layout: 'fit' as const, minOrderPaisa: DEFAULT_MIN_ORDER_PAISA })),
        });
        const owner = await tx.shopUser.create({ data: { shopId: shop.id, phone: input.phone, name: input.ownerName, role: 'owner', passwordHash } });
        await this.audit.record(
          { kind: 'signup', name: input.ownerName },
          { action: 'shop.signed_up', shopId: shop.id, targetType: 'shop', targetId: shop.id, details: { slug: shop.slug, name: shop.name, ownerPhone: owner.phone } },
          tx,
        );
        return shop;
      });
      return {
        shop: { name: shop.name, slug: shop.slug, status: shop.status },
        message: `Thanks. ${shop.name} is waiting for approval; you can log in with your phone number as soon as it is activated. Trial: ${TRIAL_DAYS} days from approval.`,
      };
    } catch (err) {
      // Two sign-ups racing for the same slug or phone.
      if (err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002') throw new ConflictException('That phone number was just taken, or another shop of the same name signed up at the same moment. Try again.');
      throw err;
    }
  }

  /** Changes the caller's password, ends their other sessions and returns a fresh token. */
  async changePassword(userId: string, input: ChangePasswordInput) {
    const updated = await this.users.changeOwnPassword(userId, input);
    return { accessToken: await this.token(updated) };
  }
}
