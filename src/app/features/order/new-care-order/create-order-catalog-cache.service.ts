import { Injectable, signal } from '@angular/core';

import { AuthSession } from '../../../core/auth/auth-session.model';
import { BillTemplate, BillTemplateAssignment } from '../../admin-app/billing-settings/billing-template.models';
import { BusinessProfile } from '../../admin-app/business-details/business-details.models';
import { PaymentOptionsConfig } from '../../admin-app/payment-options/payment-options.models';
import { CustomerDetail } from '../../customer/customer-engagement.service';
import { Pack } from '../../product/packs/packs.service';
import { Offer } from '../../saas-tenant-admin/models';
import { Order, ProductsTabCategoryDetail, ProductsTabContext, TaxProfile, TenantConfigPayload } from '../orders/orders.service';

export interface CreateOrderCatalogScope {
  tenantId: string;
  storeSlug: string;
}

export type OfflineProductImageMode = 'THUMBNAIL' | 'FIRST_IMAGE' | 'ALL_IMAGES';
type OfflineImageSize = 'THUMB' | 'FULL' | 'ORIGINAL';

export interface OfflineImageOptions {
  categories: boolean;
  products: boolean;
  productMode: OfflineProductImageMode;
}

export interface OfflineImageTarget {
  url: string;
  size: OfflineImageSize;
}

const IMAGE_SIZE_RANK: Record<OfflineImageSize, number> = { THUMB: 0, FULL: 1, ORIGINAL: 2 };
const IMAGE_SIZE_TRANSFORM: Record<OfflineImageSize, string> = {
  THUMB: 'w_240,c_limit,q_auto',
  FULL: 'w_600,c_limit,q_auto',
  ORIGINAL: '',
};

export interface OfflineStockEntry {
  groupId: string;
  availableQtyInBase: number;
  convertedQtyInBase: number;
  variantTracked?: boolean;
}

export interface CreateOrderCatalogSnapshot {
  context: ProductsTabContext;
  categoryDetails: Record<string, ProductsTabCategoryDetail>;
  packs: Pack[];
  customers: CustomerDetail[];
  offers: Offer[];
  paymentOptions: PaymentOptionsConfig | null;
  businessProfile: BusinessProfile | null;
  billTemplates: {
    assignments: BillTemplateAssignment[];
    templates: BillTemplate[];
  };
  tenantConfig: TenantConfigPayload | null;
  taxProfiles: TaxProfile[];
  groupTaxProfiles: Record<string, string | null>;
  stock: Record<string, OfflineStockEntry>;
  holdingOrders: Order[];
  session: AuthSession | null;
  orderCount: number | null;
  itemUpdatedAt?: Record<string, string>;
}

export interface CreateOrderCatalogCacheRecord extends CreateOrderCatalogSnapshot {
  scopeKey: string;
  tenantId: string;
  storeSlug: string;
  lastUpdated: string;
  schemaVersion: number;
}

@Injectable({ providedIn: 'root' })
export class CreateOrderCatalogCacheService {
  private static readonly DATABASE_NAME = 'gom-create-order-catalog';
  private static readonly DATABASE_VERSION = 3;
  private static readonly STORE_NAME = 'catalogs';
  private static readonly IMAGE_STORE_NAME = 'images';
  private static readonly SCHEMA_VERSION = 3;
  private static readonly IMAGE_DOWNLOAD_CONCURRENCY = 6;
  readonly activeEnabled = signal(false);
  readonly activeLastUpdated = signal<string | null>(null);
  readonly activeRefreshing = signal(false);
  readonly activeImageStats = signal<{ count: number; bytes: number } | null>(null);
  readonly activeScope = signal<CreateOrderCatalogScope | null>(null);
  readonly activeCart = signal<{ variantIds: string[]; customerId: string }>({ variantIds: [], customerId: '' });
  private activeRefreshHandler: (() => Promise<boolean>) | null = null;

  registerActiveCatalog(refreshHandler: () => Promise<boolean>): void {
    this.activeRefreshHandler = refreshHandler;
  }

  unregisterActiveCatalog(refreshHandler: () => Promise<boolean>): void {
    if (this.activeRefreshHandler === refreshHandler) {
      this.activeRefreshHandler = null;
      this.activeEnabled.set(false);
      this.activeLastUpdated.set(null);
      this.activeRefreshing.set(false);
      this.activeImageStats.set(null);
      this.activeScope.set(null);
      this.activeCart.set({ variantIds: [], customerId: '' });
    }
  }

  async refreshActiveCatalog(): Promise<boolean> {
    if (!this.activeRefreshHandler || this.activeRefreshing()) {
      return false;
    }

    return this.activeRefreshHandler();
  }

  async get(scope: CreateOrderCatalogScope): Promise<CreateOrderCatalogCacheRecord | null> {
    if (!this.isIndexedDbAvailable()) {
      return null;
    }

    const db = await this.openDatabase();
    try {
      return await new Promise<CreateOrderCatalogCacheRecord | null>((resolve, reject) => {
        const transaction = db.transaction(CreateOrderCatalogCacheService.STORE_NAME, 'readonly');
        const request = transaction.objectStore(CreateOrderCatalogCacheService.STORE_NAME).get(this.toScopeKey(scope));
        request.onsuccess = () => resolve((request.result as CreateOrderCatalogCacheRecord | undefined) || null);
        request.onerror = () => reject(request.error);
      });
    } finally {
      db.close();
    }
  }

  async getLatestForTenant(tenantId: string): Promise<CreateOrderCatalogCacheRecord | null> {
    if (!this.isIndexedDbAvailable()) {
      return null;
    }

    const normalizedTenantId = String(tenantId || '').trim().toLowerCase();
    const db = await this.openDatabase();
    try {
      const records = await new Promise<CreateOrderCatalogCacheRecord[]>((resolve, reject) => {
        const transaction = db.transaction(CreateOrderCatalogCacheService.STORE_NAME, 'readonly');
        const request = transaction.objectStore(CreateOrderCatalogCacheService.STORE_NAME).getAll();
        request.onsuccess = () => resolve(request.result as CreateOrderCatalogCacheRecord[]);
        request.onerror = () => reject(request.error);
      });

      return records
        .filter((record) => String(record.tenantId || '').trim().toLowerCase() === normalizedTenantId)
        .sort((left, right) => String(right.lastUpdated || '').localeCompare(String(left.lastUpdated || '')))[0] || null;
    } finally {
      db.close();
    }
  }

  isCurrentVersion(record: CreateOrderCatalogCacheRecord): boolean {
    return record.schemaVersion === CreateOrderCatalogCacheService.SCHEMA_VERSION;
  }

  async replace(
    scope: CreateOrderCatalogScope,
    snapshot: CreateOrderCatalogSnapshot,
  ): Promise<CreateOrderCatalogCacheRecord> {
    return this.put({
      ...snapshot,
      scopeKey: this.toScopeKey(scope),
      tenantId: scope.tenantId,
      storeSlug: scope.storeSlug,
      lastUpdated: new Date().toISOString(),
      schemaVersion: CreateOrderCatalogCacheService.SCHEMA_VERSION,
    });
  }

  async upsertCustomer(scope: CreateOrderCatalogScope, customer: CustomerDetail): Promise<void> {
    const record = await this.get(scope);
    if (!record || !this.isCurrentVersion(record)) {
      return;
    }

    const customers = [customer, ...record.customers.filter((row) => row._id !== customer._id)];
    await this.put({ ...record, customers });
  }

  async replaceCustomer(scope: CreateOrderCatalogScope, previousId: string, customer: CustomerDetail): Promise<void> {
    const record = await this.get(scope);
    if (!record) {
      return;
    }

    const customers = [customer, ...record.customers.filter((row) => row._id !== previousId && row._id !== customer._id)];
    await this.put({ ...record, customers });
  }

  async mutate(
    scope: CreateOrderCatalogScope,
    change: (record: CreateOrderCatalogCacheRecord) => CreateOrderCatalogCacheRecord,
  ): Promise<CreateOrderCatalogCacheRecord | null> {
    const record = await this.get(scope);
    if (!record) {
      return null;
    }

    return this.put(change(record));
  }

  async setHoldingOrders(scope: CreateOrderCatalogScope, holdingOrders: Order[]): Promise<void> {
    const record = await this.get(scope);
    if (!record) {
      return;
    }

    await this.put({ ...record, holdingOrders });
  }

  async deductStock(
    scope: CreateOrderCatalogScope,
    items: Array<{ variantId: string; quantity: number }>,
  ): Promise<void> {
    const record = await this.get(scope);
    if (!record) {
      return;
    }

    const stock = { ...(record.stock || {}) };
    const deductions = new Map<string, number>();
    for (const item of items) {
      const entry = stock[item.variantId];
      if (!entry) {
        continue;
      }

      const poolKey = this.toStockPoolKey(item.variantId, entry);
      const deducted = entry.convertedQtyInBase * item.quantity;
      deductions.set(poolKey, (deductions.get(poolKey) || 0) + deducted);
    }

    for (const [variantId, entry] of Object.entries(stock)) {
      const deducted = deductions.get(this.toStockPoolKey(variantId, entry));
      if (deducted) {
        stock[variantId] = { ...entry, availableQtyInBase: Math.max(0, entry.availableQtyInBase - deducted) };
      }
    }

    await this.put({ ...record, stock });
  }

  private toStockPoolKey(variantId: string, entry: OfflineStockEntry): string {
    return entry.variantTracked ? `v:${variantId}` : `g:${entry.groupId}`;
  }

  async clear(scope: CreateOrderCatalogScope): Promise<void> {
    if (!this.isIndexedDbAvailable()) {
      return;
    }

    const db = await this.openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(
          [CreateOrderCatalogCacheService.STORE_NAME, CreateOrderCatalogCacheService.IMAGE_STORE_NAME],
          'readwrite',
        );
        transaction.objectStore(CreateOrderCatalogCacheService.STORE_NAME).delete(this.toScopeKey(scope));
        transaction.objectStore(CreateOrderCatalogCacheService.IMAGE_STORE_NAME).clear();
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
      this.activeImageStats.set(null);
    } finally {
      db.close();
    }
  }

  collectImageTargets(record: CreateOrderCatalogCacheRecord, options: OfflineImageOptions): OfflineImageTarget[] {
    const targets = new Map<string, OfflineImageTarget>();
    const add = (value: string | null | undefined, size: OfflineImageSize) => {
      const url = String(value || '').trim();
      if (!/^https?:\/\//i.test(url)) {
        return;
      }

      const existing = targets.get(url);
      if (!existing || IMAGE_SIZE_RANK[size] > IMAGE_SIZE_RANK[existing.size]) {
        targets.set(url, { url, size });
      }
    };

    if (options.categories) {
      for (const collection of record.context?.collections || []) {
        for (const category of collection.categories || []) {
          add(category.imageUrl, 'THUMB');
        }
      }
      for (const category of record.context?.others?.categories || []) {
        add(category.imageUrl, 'THUMB');
      }
    }

    if (options.products) {
      const productSize: OfflineImageSize = options.productMode === 'THUMBNAIL' ? 'THUMB' : 'FULL';
      for (const detail of Object.values(record.categoryDetails || {})) {
        const groupImages = new Map((detail.groups || []).map((group) => [group.id, String(group.imageUrl || '').trim()]));
        for (const variant of detail.variants || []) {
          const groupImage = groupImages.get(variant.groupId) || variant.groupImageUrl;
          const photos = (variant.images || []).filter((media) => media.mediaType !== 'VIDEO');

          if (options.productMode === 'THUMBNAIL') {
            add(photos[0]?.url || groupImage, productSize);
          } else {
            add(groupImage, productSize);
            const selected = options.productMode === 'ALL_IMAGES' ? photos : photos.slice(0, 1);
            selected.forEach((media) => add(media.url, productSize));
          }
        }
      }
    }

    for (const account of record.paymentOptions?.upiAccounts || []) {
      add(account.qrCodeUrl, 'ORIGINAL');
    }

    return [...targets.values()];
  }

  async syncImages(targets: OfflineImageTarget[]): Promise<{ saved: number; failed: number }> {
    if (!this.isIndexedDbAvailable() || typeof fetch === 'undefined') {
      return { saved: 0, failed: 0 };
    }

    void this.requestPersistentStorage();
    const wantedKeys = new Set(targets.map((target) => this.toImageKey(target)));
    const imageStore = CreateOrderCatalogCacheService.IMAGE_STORE_NAME;
    const db = await this.openDatabase();
    try {
      const storedKeys = (await this.requestToPromise(
        db.transaction(imageStore, 'readonly').objectStore(imageStore).getAllKeys(),
      )).map(String);
      const storedSet = new Set(storedKeys);

      const staleKeys = storedKeys.filter((key) => !wantedKeys.has(key));
      if (staleKeys.length) {
        await new Promise<void>((resolve, reject) => {
          const transaction = db.transaction(imageStore, 'readwrite');
          const store = transaction.objectStore(imageStore);
          staleKeys.forEach((key) => store.delete(key));
          transaction.oncomplete = () => resolve();
          transaction.onerror = () => reject(transaction.error);
          transaction.onabort = () => reject(transaction.error);
        });
      }

      const missing = targets.filter((target) => !storedSet.has(this.toImageKey(target)));
      let saved = 0;
      let failed = 0;
      let nextIndex = 0;
      const worker = async (): Promise<void> => {
        while (nextIndex < missing.length) {
          const target = missing[nextIndex++];
          const blob = await this.downloadImage(target);
          if (!blob) {
            failed++;
            continue;
          }

          try {
            await this.requestToPromise(
              db.transaction(imageStore, 'readwrite').objectStore(imageStore).put({
                key: this.toImageKey(target),
                url: target.url,
                size: target.size,
                blob,
                savedAt: new Date().toISOString(),
              }),
            );
            saved++;
          } catch {
            failed++;
          }
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(CreateOrderCatalogCacheService.IMAGE_DOWNLOAD_CONCURRENCY, missing.length) }, worker),
      );

      return { saved, failed };
    } finally {
      db.close();
    }
  }

  async loadImageUrls(): Promise<Map<string, string>> {
    const imageUrls = new Map<string, string>();
    if (!this.isIndexedDbAvailable()) {
      return imageUrls;
    }

    const db = await this.openDatabase();
    let imageCount = 0;
    let imageBytes = 0;
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(CreateOrderCatalogCacheService.IMAGE_STORE_NAME, 'readonly');
        const request = transaction.objectStore(CreateOrderCatalogCacheService.IMAGE_STORE_NAME).openCursor();
        request.onsuccess = () => {
          const cursor = request.result;
          if (!cursor) {
            resolve();
            return;
          }

          const { url, blob } = cursor.value as { url: string; blob: Blob };
          imageUrls.set(url, URL.createObjectURL(blob));
          imageCount++;
          imageBytes += blob.size;
          cursor.continue();
        };
        request.onerror = () => reject(request.error);
      });
      this.activeImageStats.set({ count: imageCount, bytes: imageBytes });
      return imageUrls;
    } finally {
      db.close();
    }
  }

  releaseImageUrls(imageUrls: ReadonlyMap<string, string>): void {
    imageUrls.forEach((objectUrl) => URL.revokeObjectURL(objectUrl));
  }

  private async requestPersistentStorage(): Promise<void> {
    try {
      if (typeof navigator !== 'undefined' && navigator.storage?.persist && !(await navigator.storage.persisted())) {
        await navigator.storage.persist();
      }
    } catch {
      // Persistence is best-effort; the browser may still evict data under storage pressure.
    }
  }

  private async downloadImage(target: OfflineImageTarget): Promise<Blob | null> {
    try {
      const response = await fetch(this.toOfflineImageRequestUrl(target), { mode: 'cors' });
      if (!response.ok) {
        return null;
      }

      const blob = await response.blob();
      return blob.type.startsWith('image/') ? blob : null;
    } catch {
      return null;
    }
  }

  private toImageKey(target: OfflineImageTarget): string {
    return `${target.size}::${target.url}`;
  }

  private toOfflineImageRequestUrl(target: OfflineImageTarget): string {
    const transform = IMAGE_SIZE_TRANSFORM[target.size];
    return transform && target.url.includes('res.cloudinary.com') && target.url.includes('/image/upload/')
      ? target.url.replace('/image/upload/', `/image/upload/${transform}/`)
      : target.url;
  }

  private requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  private async put(record: CreateOrderCatalogCacheRecord): Promise<CreateOrderCatalogCacheRecord> {
    if (!this.isIndexedDbAvailable()) {
      return record;
    }

    const db = await this.openDatabase();
    try {
      await new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(CreateOrderCatalogCacheService.STORE_NAME, 'readwrite');
        const request = transaction.objectStore(CreateOrderCatalogCacheService.STORE_NAME).put(record);
        request.onsuccess = () => resolve();
        request.onerror = () => reject(request.error);
      });
      return record;
    } finally {
      db.close();
    }
  }

  private openDatabase(): Promise<IDBDatabase> {
    return new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open(
        CreateOrderCatalogCacheService.DATABASE_NAME,
        CreateOrderCatalogCacheService.DATABASE_VERSION,
      );
      request.onupgradeneeded = (event) => {
        const db = request.result;
        if (!db.objectStoreNames.contains(CreateOrderCatalogCacheService.STORE_NAME)) {
          db.createObjectStore(CreateOrderCatalogCacheService.STORE_NAME, { keyPath: 'scopeKey' });
        }
        if (event.oldVersion < 3 && db.objectStoreNames.contains(CreateOrderCatalogCacheService.IMAGE_STORE_NAME)) {
          db.deleteObjectStore(CreateOrderCatalogCacheService.IMAGE_STORE_NAME);
        }
        if (!db.objectStoreNames.contains(CreateOrderCatalogCacheService.IMAGE_STORE_NAME)) {
          db.createObjectStore(CreateOrderCatalogCacheService.IMAGE_STORE_NAME, { keyPath: 'key' });
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error('Create Order catalog database is blocked'));
    });
  }

  private toScopeKey(scope: CreateOrderCatalogScope): string {
    return `${String(scope.tenantId || '').trim().toLowerCase()}::${String(scope.storeSlug || '').trim().toLowerCase()}`;
  }

  private isIndexedDbAvailable(): boolean {
    return typeof indexedDB !== 'undefined';
  }
}
