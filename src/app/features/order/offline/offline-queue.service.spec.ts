import { provideZonelessChangeDetection, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { AuthSessionService } from '../../../core/auth/auth-session.service';
import { CreateDraftPayload } from '../orders/orders.service';
import { OFFLINE_ID_PREFIX, OfflineOrderPayload, OfflineQueueService } from './offline-queue.service';

describe('OfflineQueueService', () => {
  let service: OfflineQueueService;
  let tenantId: string;
  let scope: { tenantId: string; storeSlug: string };

  const draft = (customerId: string): CreateDraftPayload => ({
    orderSource: 'SHOP_COUNTER',
    deliveryType: 'PICKUP',
    orderType: 'WALK_IN_INSTANT',
    customerId,
    items: [{ variantId: 'variant-1', quantity: 2 }],
  });

  const orderPayload = (customerId: string): OfflineOrderPayload => ({
    draft: draft(customerId),
    customer: { id: customerId, name: 'Asha', phone: '9876543210' },
    localOrderNo: 'OFF-20260101-001',
    snapshot: { subTotal: 100, discount: 0, tax: 5, deliveryCharge: 0, grandTotal: 105 },
  });

  beforeEach(async () => {
    tenantId = `tenant-${crypto.randomUUID()}`;
    scope = { tenantId, storeSlug: 'store-a' };
    TestBed.configureTestingModule({
      providers: [provideZonelessChangeDetection(), {
        provide: AuthSessionService,
        useValue: {
          session: signal({ tenantId }),
          getTenantHeaders: () => ({ 'x-tenant-id': tenantId }),
        },
      }],
    });
    service = TestBed.inject(OfflineQueueService);
  });

  afterEach(async () => {
    for (const item of await service.list(tenantId)) {
      await service.remove(item.id);
    }
  });

  it('creates ids with the offline prefix', () => {
    expect(service.createId().startsWith(OFFLINE_ID_PREFIX)).toBeTrue();
  });

  it('stores items with the captured tenant headers and a pending status', async () => {
    const saved = await service.enqueue(scope, { type: 'ORDER', payload: orderPayload('customer-1') });
    const items = await service.list(tenantId);

    expect(items.length).toBe(1);
    expect(items[0].id).toBe(saved.id);
    expect(items[0].status).toBe('PENDING');
    expect(items[0].headers['x-tenant-id']).toBe(tenantId);
  });

  it('keeps the tenants separate', async () => {
    await service.enqueue(scope, { type: 'ORDER', payload: orderPayload('customer-1') });

    expect(await service.list('another-tenant')).toEqual([]);
  });

  it('summarises the queue by type and failures', async () => {
    await service.enqueue(scope, { type: 'CUSTOMER', payload: { tempId: 'offline-c1', name: 'Asha', phone: '9876543210' } });
    await service.enqueue(scope, { type: 'HOLD', payload: orderPayload('offline-c1') });
    const order = await service.enqueue(scope, { type: 'ORDER', payload: orderPayload('offline-c1') });
    await service.put({ ...order, status: 'FAILED', lastError: 'boom' });

    expect(service.summary()).toEqual({ customers: 1, holds: 1, orders: 1, holdDeletes: 0, failed: 1, total: 3 });
  });

  it('points queued holds and orders at the real customer once it is synced', async () => {
    await service.enqueue(scope, { type: 'ORDER', payload: orderPayload('offline-c1') });
    await service.enqueue(scope, { type: 'ORDER', payload: orderPayload('customer-9') });

    await service.replaceCustomerId(tenantId, 'offline-c1', {
      _id: 'customer-1',
      name: 'Asha',
      phone: '9876543210',
      status: 'ACTIVE',
    });

    const items = await service.list(tenantId);
    const customerIds = items.map((item) => (item.type === 'ORDER' ? item.payload.draft.customerId : ''));
    expect(customerIds.sort()).toEqual(['customer-1', 'customer-9']);
  });

  it('removes items and refreshes the summary', async () => {
    const item = await service.enqueue(scope, { type: 'HOLD_DELETE', payload: { orderId: 'order-1' } });

    await service.remove(item.id);

    expect(await service.list(tenantId)).toEqual([]);
    expect(service.summary().total).toBe(0);
  });
});
