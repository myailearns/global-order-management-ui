import { Injectable, computed, inject, signal } from '@angular/core';

import { AuthSessionService } from '../../../core/auth/auth-session.service';

const STORAGE_KEY = 'gom-create-order-offline-tenant';

@Injectable({ providedIn: 'root' })
export class OfflineModeService {
  private readonly authSession = inject(AuthSessionService);
  private readonly offlineTenantId = signal<string | null>(this.readStoredTenantId());
  private readonly currentTenantId = computed(() => this.normalize(this.authSession.session()?.tenantId));

  readonly isOffline = computed(() => {
    const offlineTenantId = this.offlineTenantId();
    return !!offlineTenantId && offlineTenantId === this.currentTenantId();
  });

  goOffline(): void {
    const tenantId = this.currentTenantId();
    if (!tenantId) {
      return;
    }

    this.offlineTenantId.set(tenantId);
    this.persist(tenantId);
  }

  goOnline(): void {
    this.offlineTenantId.set(null);
    this.persist(null);
  }

  private readStoredTenantId(): string | null {
    try {
      return localStorage.getItem(STORAGE_KEY) || null;
    } catch {
      return null;
    }
  }

  private persist(tenantId: string | null): void {
    try {
      if (tenantId) {
        localStorage.setItem(STORAGE_KEY, tenantId);
      } else {
        localStorage.removeItem(STORAGE_KEY);
      }
    } catch {
      // The mode still applies for this session when storage is unavailable.
    }
  }

  private normalize(value: string | null | undefined): string {
    return String(value || '').trim().toLowerCase();
  }
}
