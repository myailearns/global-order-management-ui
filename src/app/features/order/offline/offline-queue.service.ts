import { Injectable, inject, signal } from '@angular/core';

import { AuthSessionService } from '../../../core/auth/auth-session.service';
import { CustomerDetail } from '../../customer/customer-engagement.service';
import { CreateDraftPayload, Order } from '../orders/orders.service';

export const OFFLINE_ID_PREFIX = 'offline-';
export const OFFLINE_WALK_IN_CUSTOMER_ID = `${OFFLINE_ID_PREFIX}walk-in`;

export type OfflinePaymentMode = 'CASH' | 'UPI_MANUAL' | 'NET_BANKING';
export type OfflineQueueStatus = 'PENDING' | 'FAILED';

export interface OfflineCustomerPayload {
  tempId: string;
  name: string;
  phone: string;
  email?: string;
}

export interface OfflineOrderPayload {
  draft: CreateDraftPayload;
  customer: { id: string; name: string; phone: string };
  localOrderNo: string;
  placement?: {
    paymentMode: OfflinePaymentMode;
    paymentCollectionStage: 'AT_ORDER';
    paymentReceived: boolean;
  };
  snapshot: {
    subTotal: number;
    discount: number;
    tax: number;
    deliveryCharge: number;
    grandTotal: number;
  };
  heldOrder?: Order;
  draftId?: string;
}

export interface OfflineHoldDeletePayload {
  orderId: string;
  orderNo?: string;
}

interface OfflineQueueBase {
  id: string;
  tenantId: string;
  storeSlug: string;
  headers: Record<string, string>;
  createdAt: string;
  status: OfflineQueueStatus;
  attempts: number;
  lastError: string | null;
}

export type OfflineQueueItem =
  | (OfflineQueueBase & { type: 'CUSTOMER'; payload: OfflineCustomerPayload })
  | (OfflineQueueBase & { type: 'HOLD' | 'ORDER'; payload: OfflineOrderPayload })
  | (OfflineQueueBase & { type: 'HOLD_DELETE'; payload: OfflineHoldDeletePayload });

export type NewOfflineQueueItem =
  | { type: 'CUSTOMER'; payload: OfflineCustomerPayload }
  | { type: 'HOLD' | 'ORDER'; payload: OfflineOrderPayload }
  | { type: 'HOLD_DELETE'; payload: OfflineHoldDeletePayload };

export interface OfflineQueueSummary {
  customers: number;
  holds: number;
  orders: number;
  holdDeletes: number;
  failed: number;
  total: number;
}

const EMPTY_SUMMARY: OfflineQueueSummary = { customers: 0, holds: 0, orders: 0, holdDeletes: 0, failed: 0, total: 0 };

@Injectable({ providedIn: 'root' })
export class OfflineQueueService {
  private static readonly DATABASE_NAME = 'gom-offline-outbox';
  private static readonly STORE_NAME = 'items';
  private readonly authSession = inject(AuthSessionService);

  readonly summary = signal<OfflineQueueSummary>(EMPTY_SUMMARY);

  createId(): string {
    const random = typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
    return `${OFFLINE_ID_PREFIX}${random}`;
  }

  async enqueue(
    scope: { tenantId: string; storeSlug: string },
    item: NewOfflineQueueItem,
    id: string = this.createId(),
  ): Promise<OfflineQueueItem> {
    const record = {
      ...item,
      id,
      tenantId: scope.tenantId,
      storeSlug: scope.storeSlug,
      headers: this.authSession.getTenantHeaders(),
      createdAt: new Date().toISOString(),
      status: 'PENDING',
      attempts: 0,
      lastError: null,
    } as OfflineQueueItem;
    await this.put(record);
    return record;
  }

  async list(tenantId?: string): Promise<OfflineQueueItem[]> {
    const normalizedTenantId = this.normalize(tenantId ?? this.authSession.session()?.tenantId);
    if (!this.isAvailable() || !normalizedTenantId) {
      return [];
    }

    const db = await this.openDatabase();
    try {
      const items = await new Promise<OfflineQueueItem[]>((resolve, reject) => {
        const request = db
          .transaction(OfflineQueueService.STORE_NAME, 'readonly')
          .objectStore(OfflineQueueService.STORE_NAME)
          .getAll();
        request.onsuccess = () => resolve(request.result as OfflineQueueItem[]);
        request.onerror = () => reject(request.error);
      });

      return items
        .filter((item) => this.normalize(item.tenantId) === normalizedTenantId)
        .sort((left, right) => left.createdAt.localeCompare(right.createdAt));
    } finally {
      db.close();
    }
  }

  async put(item: OfflineQueueItem): Promise<void> {
    if (!this.isAvailable()) {
      throw new Error('Offline storage is not available in this browser.');
    }

    const db = await this.openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(OfflineQueueService.STORE_NAME, 'readwrite');
        transaction.objectStore(OfflineQueueService.STORE_NAME).put(item);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
    await this.refreshSummary();
  }

  async remove(id: string): Promise<void> {
    if (!this.isAvailable()) {
      return;
    }

    const db = await this.openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(OfflineQueueService.STORE_NAME, 'readwrite');
        transaction.objectStore(OfflineQueueService.STORE_NAME).delete(id);
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    } finally {
      db.close();
    }
    await this.refreshSummary();
  }

  async replaceCustomerId(tenantId: string, tempId: string, customer: CustomerDetail): Promise<void> {
    const items = await this.list(tenantId);
    for (const item of items) {
      if (item.type !== 'HOLD' && item.type !== 'ORDER') {
        continue;
      }

      if (item.payload.draft.customerId !== tempId && item.payload.customer.id !== tempId) {
        continue;
      }

      await this.put({
        ...item,
        payload: {
          ...item.payload,
          draft: { ...item.payload.draft, customerId: customer._id },
          customer: { id: customer._id, name: customer.name, phone: customer.phone },
        },
      });
    }
  }

  async refreshSummary(): Promise<void> {
    try {
      const items = await this.list();
      const summary = items.reduce<OfflineQueueSummary>((result, item) => ({
        customers: result.customers + (item.type === 'CUSTOMER' ? 1 : 0),
        holds: result.holds + (item.type === 'HOLD' ? 1 : 0),
        orders: result.orders + (item.type === 'ORDER' ? 1 : 0),
        holdDeletes: result.holdDeletes + (item.type === 'HOLD_DELETE' ? 1 : 0),
        failed: result.failed + (item.status === 'FAILED' ? 1 : 0),
        total: result.total + 1,
      }), { ...EMPTY_SUMMARY });
      this.summary.set(summary);
    } catch {
      this.summary.set(EMPTY_SUMMARY);
    }
  }

  private openDatabase(): Promise<IDBDatabase> {
    return new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(OfflineQueueService.DATABASE_NAME, 1);
      request.onupgradeneeded = () => {
        const db = request.result;
        if (!db.objectStoreNames.contains(OfflineQueueService.STORE_NAME)) {
          db.createObjectStore(OfflineQueueService.STORE_NAME, { keyPath: 'id' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Offline queue database is blocked'));
    });
  }

  private isAvailable(): boolean {
    return typeof indexedDB !== 'undefined';
  }

  private normalize(value: string | null | undefined): string {
    return String(value || '').trim().toLowerCase();
  }
}
