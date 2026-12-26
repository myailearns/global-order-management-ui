import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { AuthSessionService } from '../../../core/auth/auth-session.service';
import { OfflineModeService } from './offline-mode.service';

describe('OfflineModeService', () => {
  const storageKey = 'gom-create-order-offline-tenant';
  const session = signal<{ tenantId: string } | null>({ tenantId: 'tenant-a' });

  const createService = (): OfflineModeService => {
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), { provide: AuthSessionService, useValue: { session } }],
    });
    return TestBed.inject(OfflineModeService);
  };

  beforeEach(() => {
    localStorage.removeItem(storageKey);
    session.set({ tenantId: 'tenant-a' });
  });

  afterEach(() => localStorage.removeItem(storageKey));

  it('starts online', () => {
    expect(createService().isOffline()).toBeFalse();
  });

  it('goes offline and back online', () => {
    const service = createService();

    service.goOffline();
    expect(service.isOffline()).toBeTrue();

    service.goOnline();
    expect(service.isOffline()).toBeFalse();
  });

  it('restores the offline mode after a reload for the same tenant only', () => {
    localStorage.setItem(storageKey, 'tenant-a');
    const service = createService();
    expect(service.isOffline()).toBeTrue();

    session.set({ tenantId: 'tenant-b' });
    expect(service.isOffline()).toBeFalse();
  });
});
