import { HttpClient, HttpContext, HttpErrorResponse, HttpHeaders } from '@angular/common/http';
import { Injectable, inject, signal } from '@angular/core';
import { firstValueFrom } from 'rxjs';

import { environment } from '../../../../environments/environment';
import { ALLOW_OFFLINE_MODE_REQUEST } from '../../../core/http/offline-mode.interceptor';
import { AuthSessionService } from '../../../core/auth/auth-session.service';
import { CustomerDetail } from '../../customer/customer-engagement.service';
import { CreateOrderCatalogCacheService } from '../new-care-order/create-order-catalog-cache.service';
import { OFFLINE_ID_PREFIX, OFFLINE_WALK_IN_CUSTOMER_ID, OfflineQueueItem, OfflineQueueService } from './offline-queue.service';

export interface OfflineSyncResult {
  customers: number;
  holds: number;
  orders: number;
  holdDeletes: number;
  failed: number;
  stoppedOffline: boolean;
}

interface ApiEnvelope<T> {
  data: T;
}

const EMPTY_RESULT: OfflineSyncResult = {
  customers: 0,
  holds: 0,
  orders: 0,
  holdDeletes: 0,
  failed: 0,
  stoppedOffline: false,
};

@Injectable({ providedIn: 'root' })
export class OfflineSyncService {
  private readonly http = inject(HttpClient);
  private readonly queue = inject(OfflineQueueService);
  private readonly authSession = inject(AuthSessionService);
  private readonly catalogCache = inject(CreateOrderCatalogCacheService);
  private readonly apiBaseUrl = environment.apiBaseUrl;

  readonly syncing = signal(false);
  readonly progress = signal<{ done: number; total: number } | null>(null);
  readonly completedCount = signal(0);

  async syncAll(): Promise<OfflineSyncResult> {
    if (this.syncing()) {
      return { ...EMPTY_RESULT };
    }

    const tenantId = String(this.authSession.session()?.tenantId || '').trim();
    const items = this.orderForSync(await this.queue.list(tenantId));
    if (!items.length) {
      return { ...EMPTY_RESULT };
    }

    const result: OfflineSyncResult = { ...EMPTY_RESULT };
    this.syncing.set(true);
    this.progress.set({ done: 0, total: items.length });
    try {
      for (const [index, item] of items.entries()) {
        this.progress.set({ done: index, total: items.length });
        try {
          await this.syncItem(item);
          await this.queue.remove(item.id);
          this.countSynced(result, item);
        } catch (error: unknown) {
          if (this.isNetworkError(error)) {
            result.stoppedOffline = true;
            break;
          }

          result.failed++;
          await this.queue.put({
            ...item,
            status: 'FAILED',
            attempts: item.attempts + 1,
            lastError: this.getErrorMessage(error),
          });
        }
      }
    } finally {
      this.syncing.set(false);
      this.progress.set(null);
      await this.queue.refreshSummary();
      this.completedCount.update((count) => count + 1);
    }

    return result;
  }

  private orderForSync(items: OfflineQueueItem[]): OfflineQueueItem[] {
    const rank = (item: OfflineQueueItem): number => {
      if (item.type === 'CUSTOMER') return 0;
      if (item.type === 'HOLD_DELETE') return 2;
      return 1;
    };

    return [...items].sort((left, right) => rank(left) - rank(right) || left.createdAt.localeCompare(right.createdAt));
  }

  private async syncItem(item: OfflineQueueItem): Promise<void> {
    switch (item.type) {
      case 'CUSTOMER':
        await this.syncCustomer(item);
        return;
      case 'HOLD':
      case 'ORDER':
        await this.syncOrder(item);
        return;
      case 'HOLD_DELETE':
        await this.syncHoldDelete(item);
        return;
    }
  }

  private async syncCustomer(item: Extract<OfflineQueueItem, { type: 'CUSTOMER' }>): Promise<void> {
    const { tempId, name, phone, email } = item.payload;
    const response = await firstValueFrom(this.http.post<ApiEnvelope<{ customer: CustomerDetail }>>(
      `${this.apiBaseUrl}/customers/resolve`,
      { phone, name, ...(email ? { email } : {}) },
      this.requestOptions(item),
    ));

    const customer = response.data.customer;
    await this.queue.replaceCustomerId(item.tenantId, tempId, customer);
    await this.catalogCache
      .replaceCustomer({ tenantId: item.tenantId, storeSlug: item.storeSlug }, tempId, customer)
      .catch(() => undefined);
  }

  private async syncOrder(item: Extract<OfflineQueueItem, { type: 'HOLD' | 'ORDER' }>): Promise<void> {
    const { placement } = item.payload;
    let draft = item.payload.draft;
    if (draft.customerId === OFFLINE_WALK_IN_CUSTOMER_ID) {
      draft = { ...draft, customerId: await this.resolveWalkInCustomerId(item) };
    }

    if (draft.customerId.startsWith(OFFLINE_ID_PREFIX)) {
      throw new Error('The customer for this order has not been synced yet.');
    }

    let draftId = item.payload.draftId;
    if (!draftId) {
      const draftResponse = await firstValueFrom(this.http.post<ApiEnvelope<{ draftId: string }>>(
        `${this.apiBaseUrl}/orders/draft`,
        { ...draft, idempotencyKey: item.id, clientCreatedAt: item.createdAt },
        this.requestOptions(item),
      ));
      draftId = draftResponse.data.draftId;
      if (item.type === 'ORDER') {
        await this.queue.put({ ...item, payload: { ...item.payload, draftId } });
      }
    }

    if (item.type === 'ORDER' && placement) {
      await firstValueFrom(this.http.post(
        `${this.apiBaseUrl}/orders/place`,
        { draftId, idempotencyKey: item.id, ...placement },
        this.requestOptions(item),
      ));
    }
  }

  private async resolveWalkInCustomerId(item: Extract<OfflineQueueItem, { type: 'HOLD' | 'ORDER' }>): Promise<string> {
    // Derived from the offline creation time so a retry resolves the same placeholder instead of adding another.
    const phone = `9${String(new Date(item.createdAt).getTime()).slice(-9).padStart(9, '0')}`;
    const response = await firstValueFrom(this.http.post<ApiEnvelope<{ customer: CustomerDetail }>>(
      `${this.apiBaseUrl}/customers/resolve`,
      { phone, name: item.payload.customer.name || 'Walk-in Customer' },
      this.requestOptions(item),
    ));
    return String(response.data.customer._id);
  }

  private async syncHoldDelete(item: Extract<OfflineQueueItem, { type: 'HOLD_DELETE' }>): Promise<void> {
    try {
      await firstValueFrom(this.http.delete(
        `${this.apiBaseUrl}/orders/${encodeURIComponent(item.payload.orderId)}`,
        this.requestOptions(item),
      ));
    } catch (error: unknown) {
      if (!(error instanceof HttpErrorResponse && error.status === 404)) {
        throw error;
      }
    }
  }

  private requestOptions(item: OfflineQueueItem): { headers: HttpHeaders; context: HttpContext } {
    return {
      headers: new HttpHeaders(item.headers),
      context: new HttpContext().set(ALLOW_OFFLINE_MODE_REQUEST, true),
    };
  }

  private countSynced(result: OfflineSyncResult, item: OfflineQueueItem): void {
    if (item.type === 'CUSTOMER') result.customers++;
    else if (item.type === 'HOLD') result.holds++;
    else if (item.type === 'ORDER') result.orders++;
    else result.holdDeletes++;
  }

  private isNetworkError(error: unknown): boolean {
    return error instanceof HttpErrorResponse && error.status === 0;
  }

  private getErrorMessage(error: unknown): string {
    if (error instanceof HttpErrorResponse) {
      const message = String(error.error?.message || error.message || 'Request failed');
      const details = error.error?.details;
      if (details && typeof details === 'object') {
        const fields = Object.keys(details);
        if (fields.length) {
          return `${message} (${fields.join(', ')})`;
        }
      }
      return message;
    }

    return error instanceof Error ? error.message : 'Sync failed';
  }
}
