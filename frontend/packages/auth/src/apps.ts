import type { components } from '@tomato/api';

export type User = components['schemas']['User'];
export type Role = User['role'];

export const APP_NAMES = ['customer', 'restaurant', 'rider', 'admin'] as const;
export type AppName = (typeof APP_NAMES)[number];

export interface AppIdentity {
  app: AppName;
  /** The only role this app serves. Anyone else who signs in is sent to the wrong-account page. */
  role: Role;
  /**
   * Browsers share cookies between ports on localhost, so each app needs its own name: with one
   * shared name, signing in to one app would replace the session of another during development.
   */
  cookieName: string;
  /** Whether people can create their own account here. Admin accounts come from the backend seed. */
  canRegister: boolean;
}

export const APPS: Record<AppName, AppIdentity> = {
  customer: { app: 'customer', role: 'CUSTOMER', cookieName: 'tl_customer', canRegister: true },
  restaurant: {
    app: 'restaurant',
    role: 'RESTAURANT',
    cookieName: 'tl_restaurant',
    canRegister: true,
  },
  rider: { app: 'rider', role: 'RIDER', cookieName: 'tl_rider', canRegister: true },
  admin: { app: 'admin', role: 'ADMIN', cookieName: 'tl_admin', canRegister: false },
};

// A Record, not an array, so adding a role to the backend breaks the build here until it is listed.
const ROLES: Record<Role, true> = { CUSTOMER: true, RESTAURANT: true, RIDER: true, ADMIN: true };

export function isRole(value: unknown): value is Role {
  return typeof value === 'string' && Object.hasOwn(ROLES, value);
}
