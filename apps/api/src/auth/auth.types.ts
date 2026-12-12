import type { ShopUserRole } from '@qrprint/shared';

export interface ShopJwtPayload {
  sub: string; // shop user id
  shopId: string;
  role: ShopUserRole;
  v: number; // the user's token version when signed
}

export interface AdminJwtPayload {
  sub: string; // admin user id
  v: number;
}

export interface AdminContext {
  adminId: string;
}

/** Tokens say who they are for, so a shop token can't open /admin and the other way round. */
export const SHOP_AUDIENCE = 'shop';
export const ADMIN_AUDIENCE = 'admin';

export interface ShopUserContext {
  userId: string;
  shopId: string;
  role: ShopUserRole;
}
