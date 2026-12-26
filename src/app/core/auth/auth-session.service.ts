import { HttpClient } from '@angular/common/http';
import { Injectable, computed, inject, signal } from '@angular/core';
import { Observable, catchError, map, of, tap } from 'rxjs';

import { environment } from '../../../environments/environment';
import {
  AppCapability,
  AuthResult,
  AuthSession,
  EffectiveFeatureConfigs,
  FeatureConfigValue,
  PlatformLoginRequest,
  TenantLoginRequest,
  UserActor,
} from './auth-session.model';

interface ApiResponse<TData> {
  success: boolean;
  message?: string;
  data: TData;
}

interface ResetTokenValidationResult {
  valid: boolean;
  reason: 'valid' | 'expired' | 'used' | 'invalid';
  canResend: boolean;
}

const INVALID_RESET_TOKEN_RESULT: ResetTokenValidationResult = {
  valid: false,
  reason: 'invalid',
  canResend: false,
};

@Injectable({
  providedIn: 'root',
})
export class AuthSessionService {
  private readonly http = inject(HttpClient);
  private readonly storageKey = 'gom-auth-session';
  private readonly authApiUrl = `${environment.apiBaseUrl}/auth`;
  private readonly sessionState = signal<AuthSession | null>(this.readStoredSession());

  readonly session = this.sessionState.asReadonly();
  readonly isAuthenticated = computed(() => this.sessionState() !== null);

  loginPlatform(request: PlatformLoginRequest): Observable<AuthResult> {
    return this.http.post<ApiResponse<AuthSession>>(`${this.authApiUrl}/platform/login`, request).pipe(
      map((response) => response.data),
      tap((session) => this.setSession(this.sanitizeSession(session))),
      map(() => ({ success: true })),
      catchError(() => of({ success: false, errorKey: 'auth.errors.invalid_platform_credentials' })),
    );
  }

  loginTenant(request: TenantLoginRequest): Observable<AuthResult> {
    return this.http.post<ApiResponse<AuthSession>>(`${this.authApiUrl}/tenant/login`, request).pipe(
      map((response) => response.data),
      tap((session) => this.setSession(this.sanitizeSession(session))),
      map(() => ({ success: true })),
      catchError((error) => {
        const serverKey: string = error?.error?.message || error?.error?.errorKey || '';
        if (serverKey === 'auth.errors.account_locked') {
          return of({ success: false, errorKey: 'auth.errors.account_locked' });
        }
        if (serverKey === 'auth.errors.no_assigned_roles') {
          return of({ success: false, errorKey: 'auth.errors.no_assigned_roles' });
        }
        return of({ success: false, errorKey: 'auth.errors.invalid_tenant_credentials' });
      }),
    );
  }

  forgotTenantPassword(request: Pick<TenantLoginRequest, 'tenantCode' | 'email'>): Observable<AuthResult> {
    return this.http
      .post<ApiResponse<{ delivered: boolean }>>(`${this.authApiUrl}/tenant/forgot-password`, request)
      .pipe(
        map(() => ({ success: true })),
        catchError((error) => {
          const serverKey: string = error?.error?.message || error?.error?.errorKey || '';
          if (serverKey === 'auth.errors.password_reset_account_not_found') {
            return of({ success: false, errorKey: 'auth.errors.password_reset_account_not_found' });
          }
          if (serverKey === 'auth.errors.password_reset_delivery_failed') {
            return of({ success: false, errorKey: 'auth.errors.password_reset_delivery_failed' });
          }
          if (serverKey === 'auth.errors.invalid_forgot_password_request') {
            return of({ success: false, errorKey: 'auth.errors.invalid_forgot_password_request' });
          }
          return of({ success: false, errorKey: 'auth.errors.password_reset_failed' });
        }),
      );
  }

  forgotTenantId(request: { email: string }): Observable<AuthResult> {
    return this.http
      .post<ApiResponse<{ delivered: boolean }>>(`${this.authApiUrl}/tenant/forgot-tenant-id`, request)
      .pipe(
        map(() => ({ success: true })),
        catchError((error) => {
          const serverKey: string = error?.error?.message || error?.error?.errorKey || '';
          if (serverKey === 'auth.errors.tenant_id_recovery_email_not_found') {
            return of({ success: false, errorKey: 'auth.errors.tenant_id_recovery_email_not_found' });
          }
          if (serverKey === 'auth.errors.tenant_id_recovery_delivery_failed') {
            return of({ success: false, errorKey: 'auth.errors.tenant_id_recovery_delivery_failed' });
          }
          if (serverKey === 'auth.errors.invalid_forgot_tenant_id_request') {
            return of({ success: false, errorKey: 'auth.errors.invalid_forgot_tenant_id_request' });
          }
          return of({ success: false, errorKey: 'auth.errors.tenant_id_recovery_failed' });
        }),
      );
  }

  validateTenantPasswordResetToken(token: string): Observable<ResetTokenValidationResult> {
    return this.http
      .get<ApiResponse<ResetTokenValidationResult>>(`${this.authApiUrl}/tenant/reset-password/validate`, {
        params: { token },
      })
      .pipe(
        map((response) => response.data),
        catchError(() => of(INVALID_RESET_TOKEN_RESULT)),
      );
  }

  resetTenantPassword(request: { token: string; newPassword: string }): Observable<AuthResult> {
    return this.http
      .post<ApiResponse<{ reset: boolean }>>(`${this.authApiUrl}/tenant/reset-password`, request)
      .pipe(
        map(() => ({ success: true })),
        catchError((error) => {
          const serverKey: string = error?.error?.message || error?.error?.errorKey || '';
          if (serverKey === 'auth.errors.reset_link_invalid_or_expired') {
            return of({ success: false, errorKey: 'auth.errors.reset_link_invalid_or_expired' });
          }
          if (serverKey === 'auth.errors.password_too_short') {
            return of({ success: false, errorKey: 'auth.errors.password_too_short' });
          }
          if (serverKey === 'auth.errors.invalid_reset_password_request') {
            return of({ success: false, errorKey: 'auth.errors.invalid_reset_password_request' });
          }
          return of({ success: false, errorKey: 'auth.errors.password_reset_failed' });
        }),
      );
  }

  resendTenantPasswordResetLink(request: { token: string }): Observable<AuthResult> {
    return this.http
      .post<ApiResponse<{ delivered: boolean }>>(`${this.authApiUrl}/tenant/reset-password/resend`, request)
      .pipe(
        map(() => ({ success: true })),
        catchError((error) => {
          const serverKey: string = error?.error?.message || error?.error?.errorKey || '';
          if (serverKey === 'auth.errors.reset_link_not_found') {
            return of({ success: false, errorKey: 'auth.errors.reset_link_not_found' });
          }
          if (serverKey === 'auth.errors.password_reset_account_not_found') {
            return of({ success: false, errorKey: 'auth.errors.password_reset_account_not_found' });
          }
          if (serverKey === 'auth.errors.invalid_reset_token') {
            return of({ success: false, errorKey: 'auth.errors.invalid_reset_token' });
          }
          if (serverKey === 'auth.errors.password_reset_delivery_failed') {
            return of({ success: false, errorKey: 'auth.errors.password_reset_delivery_failed' });
          }
          return of({ success: false, errorKey: 'auth.errors.password_reset_failed' });
        }),
      );
  }

  refreshStoredSession(): Observable<boolean> {
    const session = this.sessionState();
    if (session?.actorType !== 'tenant' || !session?.tenantId || !session?.userId) {
      return of(true);
    }

    return this.http
      .get<ApiResponse<AuthSession>>(`${this.authApiUrl}/tenant/session`, {
        headers: this.getTenantHeaders(),
      })
      .pipe(
        map((response) => response.data),
        tap((nextSession) => this.setSession(this.sanitizeSession(nextSession))),
        map(() => true),
        catchError((error) => {
          console.error('Error refreshing tenant session:', error);
          return of(false);
        }),
      );
  }

  logout(): void {
    this.sessionState.set(null);
    localStorage.removeItem(this.storageKey);
  }

  getLandingRoute(): string {
    const session = this.sessionState();
    if (!session) {
      return '/tenant-login';
    }

    // Platform users always go to SaaS Accounts
    if (session.actorType === 'platform') {
      return '/settings/saas-accounts';
    }

    const featureRoutes: Array<{ featureKey: string; route: string }> = [
      { featureKey: 'dashboard.view', route: '/saas-admin/dashboard' },
      { featureKey: 'user.list', route: '/saas-admin/users' },
      { featureKey: 'employees.view', route: '/saas-admin/employees' },
      { featureKey: 'category.list', route: '/masters/categories' },
      { featureKey: 'order.create', route: '/orders/create' },
      { featureKey: 'order.list', route: '/orders/list' },
      { featureKey: 'group.list', route: '/product/groups' },
      { featureKey: 'offer.list', route: '/saas-admin/offers' },
      { featureKey: 'template.browse', route: '/templates/browse' },
      { featureKey: 'storefront.config', route: '/settings/web-app/storefront' },
      { featureKey: 'branding.config', route: '/settings/web-app/branding' },
      { featureKey: 'homepage.config', route: '/settings/web-app/home-page' },
      { featureKey: 'catalog.config', route: '/settings/web-app/catalog' },
      { featureKey: 'checkoutpayments.config', route: '/settings/web-app/checkout-payments' },
      { featureKey: 'delivery.management', route: '/settings/delivery-management' },
      { featureKey: 'barcode.config', route: '/settings/barcode-configs' },
      { featureKey: 'sku.config', route: '/settings/sku-configs' },
      { featureKey: 'notification.broadcast', route: '/settings/push-notifications' },
      { featureKey: 'notification.create', route: '/settings/push-notifications/create' },
      { featureKey: 'notification.manage', route: '/settings/notification-settings' },
      { featureKey: 'notification.operations', route: '/settings/notification-ops' },
      { featureKey: 'employeeCode.config', route: '/settings/employee-code' },
      { featureKey: 'createordersettings.config', route: '/admin-app/create-order-settings' },
      { featureKey: 'billing.config', route: '/admin-app/billing' },
      { featureKey: 'businessdetails.config', route: '/admin-app/business-details' },
      { featureKey: 'paymentoptions.config', route: '/admin-app/payment-options' },
      { featureKey: 'reports.sales.view', route: '/reports/sales' },
    ];
    const landingRoute = featureRoutes.find(({ featureKey }) => this.hasFeature(featureKey));

    if (landingRoute) {
      return landingRoute.route;
    }

    // If user has no accessible features, redirect to access-denied
    // This shouldn't normally happen as users should have at least one feature
    return '/access-denied?reason=feature_disabled';
  }

  getLoginRouteForActor(actor: UserActor): string {
    return actor === 'platform' ? '/platform-login' : '/tenant-login';
  }

  hasCapability(capability?: AppCapability): boolean {
    if (!capability) {
      return true;
    }

    const session = this.sessionState();
    if (!session) {
      return false;
    }

    return session.capabilities.includes(capability);
  }

  /**
   * Returns true if the current session allows write operations (create/edit/delete)
   * for a given module capability. For Epic 3.5 this maps 1:1 to capability presence;
   * future phases will add role-permission checks here.
   */
  canWrite(capability?: AppCapability): boolean {
    return this.hasCapability(capability);
  }

  hasFeature(featureKey?: string): boolean {
    const normalized = String(featureKey || '').trim().toLowerCase();
    if (!normalized) {
      return true;
    }

    const session = this.sessionState();
    if (!session) {
      console.log('[DEBUG] hasFeature: No session found');
      return false;
    }

    // Platform admins bypass all feature entitlement checks
    if (session.actorType === 'platform') {
      return true;
    }

    // When effectivePermissionKeys is present (role-gated employees), use it for fine-grained checks
    if (Array.isArray(session.effectivePermissionKeys) && session.effectivePermissionKeys.length > 0) {
      return session.effectivePermissionKeys.includes(normalized);
    }

    const keys = Array.isArray(session.featureKeys)
      ? session.featureKeys.map((item) => String(item || '').trim().toLowerCase()).filter(Boolean)
      : [];

    return keys.includes(normalized);
  }

  hasEntitlement(featureKey?: string): boolean {
    const normalized = String(featureKey || '').trim().toLowerCase();
    if (!normalized) {
      return true;
    }

    const session = this.sessionState();
    if (!session || session.actorType !== 'tenant') {
      return false;
    }

    return (session.featureKeys || [])
      .some((key) => String(key || '').trim().toLowerCase() === normalized);
  }

  getFeatureConfigNumber(featureKey: string, configKey: string): number | null {
    const session = this.sessionState();
    if (session?.actorType !== 'tenant') {
      return null;
    }

    const normalizedFeatureKey = String(featureKey || '').trim().toLowerCase();
    const normalizedConfigKey = String(configKey || '').trim().toLowerCase();
    if (!normalizedFeatureKey || !normalizedConfigKey) {
      return null;
    }

    const raw = session.effectiveFeatureConfigs?.[normalizedFeatureKey]?.[normalizedConfigKey];
    if (raw === undefined || raw === null || raw === '') {
      return null;
    }

    const parsed = Number(raw);
    if (!Number.isFinite(parsed) || parsed < 0) {
      return null;
    }

    return Math.floor(parsed);
  }

  getTenantHeaders(): Record<string, string> {
    const session = this.sessionState();
    if (session?.actorType !== 'tenant' || !session.tenantId) {
      // Do not send fallback tenant headers; this can leak data from a default tenant.
      return {};
    }

    return {
      'x-tenant-id': session.tenantId,
      'x-user-id': session.userId,
      'x-actor-id': session.userId,
      'x-user-name': session.displayName,
    };
  }

  getPlatformHeaders(): Record<string, string> {
    const session = this.sessionState();
    return {
      'x-platform-actor': session?.userId || 'platform_super_admin_ui',
    };
  }

  private setSession(session: AuthSession): void {
    this.sessionState.set(session);
    localStorage.setItem(this.storageKey, JSON.stringify(session));
  }

  private sanitizeSession(session: AuthSession): AuthSession {
    const nextSession = { ...session };
    nextSession.initials = session.initials || this.getInitials(session.displayName);
    nextSession.featureKeys = Array.isArray(session.featureKeys)
      ? [...new Set(session.featureKeys.map((item) => String(item || '').trim().toLowerCase()).filter(Boolean))]
      : [];
    nextSession.effectivePermissionKeys = Array.isArray(session.effectivePermissionKeys)
      ? [...new Set(session.effectivePermissionKeys.map((item) => String(item || '').trim().toLowerCase()).filter(Boolean))]
      : undefined;
    nextSession.effectiveFeatureConfigs = this.normalizeEffectiveFeatureConfigs(session.effectiveFeatureConfigs);
    if (session.actorType === 'tenant') {
      nextSession.tenantCode = String(session.tenantCode || '').trim().toUpperCase();
      nextSession.tenantId = String(session.tenantId || '').trim().toLowerCase();
    }

    return nextSession;
  }

  private normalizeEffectiveFeatureConfigs(configs: AuthSession['effectiveFeatureConfigs']): EffectiveFeatureConfigs {
    if (!configs || typeof configs !== 'object') {
      return {};
    }

    const normalized: EffectiveFeatureConfigs = {};

    Object.entries(configs).forEach(([featureKey, value]) => {
      const normalizedFeatureKey = String(featureKey || '').trim().toLowerCase();
      if (!normalizedFeatureKey || !value || typeof value !== 'object') {
        return;
      }

      const normalizedConfig: Record<string, FeatureConfigValue> = {};
      Object.entries(value).forEach(([configKey, configValue]) => {
        const normalizedConfigKey = String(configKey || '').trim().toLowerCase();
        if (!normalizedConfigKey) {
          return;
        }

        normalizedConfig[normalizedConfigKey] = configValue;
      });

      if (Object.keys(normalizedConfig).length > 0) {
        normalized[normalizedFeatureKey] = normalizedConfig;
      }
    });

    return normalized;
  }

  private readStoredSession(): AuthSession | null {
    const stored = localStorage.getItem(this.storageKey);
    if (!stored) {
      return null;
    }

    try {
      return JSON.parse(stored) as AuthSession;
    } catch {
      localStorage.removeItem(this.storageKey);
      return null;
    }
  }

  private getInitials(displayName: string): string {
    const words = displayName
      .split(' ')
      .map((part) => part.trim())
      .filter(Boolean)
      .slice(0, 2);

    return words.map((word) => word.charAt(0).toUpperCase()).join('');
  }
}
