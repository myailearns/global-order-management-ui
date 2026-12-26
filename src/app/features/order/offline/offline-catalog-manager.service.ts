import { Injectable, inject } from '@angular/core';
import { Observable, firstValueFrom, forkJoin, map, of } from 'rxjs';

import { CustomerDetail, CustomerEngagementService } from '../../customer/customer-engagement.service';
import {
  CreateOrderCatalogCacheRecord,
  CreateOrderCatalogCacheService,
  CreateOrderCatalogScope,
  OfflineStockEntry,
} from '../new-care-order/create-order-catalog-cache.service';
import {
  OrdersService,
  ProductsTabCategoryDetail,
  ProductsTabContext,
  ProductsTabVariantRow,
  StorefrontGroupDetail,
} from '../orders/orders.service';
import { OFFLINE_ID_PREFIX } from './offline-queue.service';

const STOCK_CHUNK_SIZE = 200;
const UPDATE_CONCURRENCY = 5;
const CUSTOMER_PAGE_SIZE = 1000;
const CUSTOMER_MAX_PAGES = 50;

export interface StockTarget {
  groupId: string;
  variantTracked: boolean;
}

export interface OfflineCategoryItem {
  id: string;
  name: string;
  productCount: number;
  updatedAt: string;
  variantIds: string[];
}

export interface OfflineProductItem {
  id: string;
  name: string;
  categories: string;
  variantCount: number;
  minPrice: number;
  maxPrice: number;
  stock: number | null;
  updatedAt: string;
  variantIds: string[];
}

export interface OfflineCustomerItem {
  id: string;
  name: string;
  phone: string;
  email: string;
  updatedAt: string;
  pendingSync: boolean;
}

export interface OfflineCatalogOverview {
  categories: OfflineCategoryItem[];
  products: OfflineProductItem[];
  customers: OfflineCustomerItem[];
}

export interface OfflineBulkResult {
  categories: number;
  products: number;
  customers: number;
  failed: number;
  imagesFailed: number;
}

export interface OfflineChangeResult {
  changed: number;
  failed: number;
  imagesFailed: number;
}

export function isVariantTrackedGroupType(groupType?: string): boolean {
  const type = String(groupType || '').toUpperCase();
  return type === 'ATTRIBUTE' || type === 'HYBRID';
}

@Injectable({ providedIn: 'root' })
export class OfflineCatalogManagerService {
  private readonly cache = inject(CreateOrderCatalogCacheService);
  private readonly ordersService = inject(OrdersService);
  private readonly customerService = inject(CustomerEngagementService);

  async loadOverview(scope: CreateOrderCatalogScope): Promise<OfflineCatalogOverview | null> {
    const record = await this.cache.get(scope).catch(() => null);
    if (!record) {
      return null;
    }

    const updatedAt = (key: string) => record.itemUpdatedAt?.[key] || record.lastUpdated;
    const details = record.categoryDetails || {};

    const categories = this.listContextCategories(record.context).map<OfflineCategoryItem>((category) => {
      const detail = details[category.id];
      return {
        id: category.id,
        name: category.name,
        productCount: detail?.groups?.length ?? 0,
        updatedAt: updatedAt(`c:${category.id}`),
        variantIds: (detail?.variants || []).map((variant) => String(variant.id)),
      };
    });

    const grouped = new Map<string, {
      name: string;
      tracked: boolean;
      categories: Set<string>;
      variants: Map<string, ProductsTabVariantRow>;
    }>();
    for (const detail of Object.values(details)) {
      for (const group of detail.groups || []) {
        const entry = grouped.get(group.id) ?? {
          name: group.name,
          tracked: isVariantTrackedGroupType(group.groupType),
          categories: new Set<string>(),
          variants: new Map<string, ProductsTabVariantRow>(),
        };
        entry.categories.add(String(detail.category?.name || ''));
        grouped.set(group.id, entry);
      }
      for (const variant of detail.variants || []) {
        grouped.get(String(variant.groupId))?.variants.set(String(variant.id), variant);
      }
    }

    const products = [...grouped.entries()].map<OfflineProductItem>(([id, entry]) => {
      const variantIds = [...entry.variants.keys()];
      const prices = [...entry.variants.values()].map((variant) => Number(variant.effectivePrice?.sellingPrice ?? 0));
      const stockEntries = variantIds.map((variantId) => record.stock?.[variantId]).filter((stock): stock is OfflineStockEntry => !!stock);
      const stock = stockEntries.length
        ? (entry.tracked
          ? stockEntries.reduce((total, stockEntry) => total + stockEntry.availableQtyInBase, 0)
          : stockEntries[0].availableQtyInBase)
        : null;

      return {
        id,
        name: entry.name,
        categories: [...entry.categories].filter(Boolean).join(', '),
        variantCount: variantIds.length,
        minPrice: prices.length ? Math.min(...prices) : 0,
        maxPrice: prices.length ? Math.max(...prices) : 0,
        stock,
        updatedAt: updatedAt(`g:${id}`),
        variantIds,
      };
    });

    const customers = (record.customers || []).map<OfflineCustomerItem>((customer) => ({
      id: customer._id,
      name: String(customer.name || ''),
      phone: String(customer.phone || ''),
      email: String(customer.email || ''),
      updatedAt: updatedAt(`u:${customer._id}`),
      pendingSync: customer._id.startsWith(OFFLINE_ID_PREFIX),
    }));

    return { categories, products, customers };
  }

  async deleteCategories(scope: CreateOrderCatalogScope, categoryIds: string[]): Promise<OfflineChangeResult> {
    const ids = new Set(categoryIds);
    const record = await this.cache.mutate(scope, (current) => this.prune({
      ...current,
      context: this.withoutCategories(current.context, ids),
      categoryDetails: Object.fromEntries(Object.entries(current.categoryDetails || {}).filter(([id]) => !ids.has(id))),
    }));
    return this.finish(record, categoryIds.length, 0);
  }

  async deleteProducts(scope: CreateOrderCatalogScope, groupIds: string[]): Promise<OfflineChangeResult> {
    const ids = new Set(groupIds);
    const record = await this.cache.mutate(scope, (current) => this.prune({
      ...current,
      categoryDetails: Object.fromEntries(Object.entries(current.categoryDetails || {}).map(([categoryId, detail]) => [
        categoryId,
        this.normalizeDetail({
          ...detail,
          groups: (detail.groups || []).filter((group) => !ids.has(group.id)),
          variants: (detail.variants || []).filter((variant) => !ids.has(String(variant.groupId))),
        }),
      ])),
    }));
    return this.finish(record, groupIds.length, 0);
  }

  async deleteCustomers(scope: CreateOrderCatalogScope, customerIds: string[]): Promise<OfflineChangeResult> {
    const ids = new Set(customerIds.filter((id) => !id.startsWith(OFFLINE_ID_PREFIX)));
    const record = await this.cache.mutate(scope, (current) => this.prune({
      ...current,
      customers: (current.customers || []).filter((customer) => !ids.has(customer._id)),
    }));
    return this.finish(record, ids.size, 0);
  }

  async updateCategories(scope: CreateOrderCatalogScope, categoryIds: string[]): Promise<OfflineChangeResult> {
    try {
      const [fetched, freshContext] = await Promise.all([
        this.mapLimited(categoryIds, (id) => firstValueFrom(this.ordersService.getStorefrontCategoryProducts(scope.storeSlug, id))),
        firstValueFrom(this.ordersService.getStorefrontProductsContext(scope.storeSlug)).catch(() => null),
      ]);
      const details = fetched.filter((detail): detail is ProductsTabCategoryDetail => !!detail);
      if (!details.length) {
        return { changed: 0, failed: categoryIds.length, imagesFailed: 0 };
      }

      const targets = new Map<string, StockTarget>();
      for (const detail of details) {
        const tracked = new Set(
          (detail.groups || []).filter((group) => isVariantTrackedGroupType(group.groupType)).map((group) => group.id),
        );
        for (const variant of detail.variants || []) {
          targets.set(String(variant.id), { groupId: String(variant.groupId), variantTracked: tracked.has(String(variant.groupId)) });
        }
      }
      const stock = await firstValueFrom(this.fetchStockLevels(targets));

      const now = new Date().toISOString();
      const freshById = new Map(details.map((detail) => [String(detail.category.id), this.normalizeDetail(detail)]));
      const record = await this.cache.mutate(scope, (current) => {
        const itemUpdatedAt = { ...(current.itemUpdatedAt || {}) };
        const categoryDetails = { ...(current.categoryDetails || {}) };
        for (const [id, detail] of freshById) {
          categoryDetails[id] = detail;
          itemUpdatedAt[`c:${id}`] = now;
          detail.groups.forEach((group) => { itemUpdatedAt[`g:${group.id}`] = now; });
        }

        return this.prune({
          ...current,
          context: freshContext ? this.withFreshCategories(current.context, freshContext, new Set(freshById.keys())) : current.context,
          categoryDetails,
          stock: { ...(current.stock || {}), ...stock },
          itemUpdatedAt,
        });
      });

      return this.finish(record, details.length, categoryIds.length - details.length);
    } catch {
      return { changed: 0, failed: categoryIds.length, imagesFailed: 0 };
    }
  }

  async updateProducts(scope: CreateOrderCatalogScope, groupIds: string[]): Promise<OfflineChangeResult> {
    try {
      const fetched = await this.mapLimited(groupIds, (id) => firstValueFrom(this.ordersService.getStorefrontGroup(scope.storeSlug, id)));
      const groups = fetched.filter((group): group is StorefrontGroupDetail => !!group);
      if (!groups.length) {
        return { changed: 0, failed: groupIds.length, imagesFailed: 0 };
      }

      const targets = new Map<string, StockTarget>();
      for (const group of groups) {
        for (const variant of group.variants || []) {
          targets.set(String(variant.id), { groupId: group.id, variantTracked: isVariantTrackedGroupType(group.groupType) });
        }
      }
      const stock = await firstValueFrom(this.fetchStockLevels(targets));

      const now = new Date().toISOString();
      const freshById = new Map(groups.map((group) => [group.id, group]));
      const record = await this.cache.mutate(scope, (current) => {
        const itemUpdatedAt = { ...(current.itemUpdatedAt || {}) };
        groups.forEach((group) => { itemUpdatedAt[`g:${group.id}`] = now; });

        return this.prune({
          ...current,
          categoryDetails: Object.fromEntries(Object.entries(current.categoryDetails || {}).map(([categoryId, detail]) => [
            categoryId,
            this.replaceGroups(detail, freshById),
          ])),
          stock: { ...(current.stock || {}), ...stock },
          itemUpdatedAt,
        });
      });

      return this.finish(record, groups.length, groupIds.length - groups.length);
    } catch {
      return { changed: 0, failed: groupIds.length, imagesFailed: 0 };
    }
  }

  async updateCustomers(scope: CreateOrderCatalogScope, customerIds: string[]): Promise<OfflineChangeResult> {
    const ids = customerIds.filter((id) => !id.startsWith(OFFLINE_ID_PREFIX));
    try {
      const fetched = await this.mapLimited(ids, async (id) => (await firstValueFrom(this.customerService.getCustomerById(id))).data);
      const customers = fetched.filter((customer): customer is NonNullable<typeof customer> => !!customer);
      if (!customers.length) {
        return { changed: 0, failed: ids.length, imagesFailed: 0 };
      }

      const now = new Date().toISOString();
      const freshById = new Map(customers.map((customer) => [customer._id, customer]));
      const record = await this.cache.mutate(scope, (current) => {
        const itemUpdatedAt = { ...(current.itemUpdatedAt || {}) };
        freshById.forEach((_customer, id) => { itemUpdatedAt[`u:${id}`] = now; });
        return {
          ...current,
          customers: (current.customers || []).map((customer) => freshById.get(customer._id) ?? customer),
          itemUpdatedAt,
        };
      });

      return this.finish(record, customers.length, ids.length - customers.length);
    } catch {
      return { changed: 0, failed: ids.length, imagesFailed: 0 };
    }
  }

  async downloadAllNew(scope: CreateOrderCatalogScope): Promise<OfflineBulkResult> {
    const result: OfflineBulkResult = { categories: 0, products: 0, customers: 0, failed: 0, imagesFailed: 0 };
    const run = async (key: 'categories' | 'products' | 'customers', task: () => Promise<OfflineChangeResult>): Promise<void> => {
      try {
        const outcome = await task();
        result[key] += outcome.changed;
        result.failed += outcome.failed;
        result.imagesFailed += outcome.imagesFailed;
      } catch {
        result.failed += 1;
      }
    };

    await run('categories', () => this.downloadNewCategories(scope));
    await run('products', () => this.downloadNewProducts(scope));
    await run('customers', () => this.downloadNewCustomers(scope));
    return result;
  }

  async updateAllStored(scope: CreateOrderCatalogScope): Promise<OfflineBulkResult> {
    const result: OfflineBulkResult = { categories: 0, products: 0, customers: 0, failed: 0, imagesFailed: 0 };
    const record = await this.cache.get(scope);
    if (!record) {
      return result;
    }

    const categoryIds = Object.keys(record.categoryDetails || {});
    const storedGroupIds = new Set(
      Object.values(record.categoryDetails || {}).flatMap((detail) => (detail.groups || []).map((group) => group.id)),
    );
    const storedCustomerIds = (record.customers || []).filter((customer) => !customer._id.startsWith(OFFLINE_ID_PREFIX)).map((customer) => customer._id);

    const [fetched, freshContext, freshCustomers] = await Promise.all([
      this.mapLimited(categoryIds, (id) => firstValueFrom(this.ordersService.getStorefrontCategoryProducts(scope.storeSlug, id))),
      categoryIds.length ? firstValueFrom(this.ordersService.getStorefrontProductsContext(scope.storeSlug)).catch(() => null) : Promise.resolve(null),
      storedCustomerIds.length ? this.fetchAllCustomers().catch(() => null) : Promise.resolve([] as CustomerDetail[]),
    ]);

    const details = fetched.filter((detail): detail is ProductsTabCategoryDetail => !!detail);
    result.failed += categoryIds.length - details.length + (freshCustomers ? 0 : 1);

    const freshGroups = new Map<string, StorefrontGroupDetail>();
    for (const detail of details) {
      for (const group of detail.groups || []) {
        if (storedGroupIds.has(group.id) && !freshGroups.has(group.id)) {
          freshGroups.set(group.id, {
            ...group,
            variants: (detail.variants || []).filter((variant) => String(variant.groupId) === group.id),
          });
        }
      }
    }

    const targets = new Map<string, StockTarget>();
    for (const group of freshGroups.values()) {
      for (const variant of group.variants) {
        targets.set(String(variant.id), { groupId: group.id, variantTracked: isVariantTrackedGroupType(group.groupType) });
      }
    }
    const stock = targets.size ? await firstValueFrom(this.fetchStockLevels(targets)) : {};

    const now = new Date().toISOString();
    const freshCustomerById = new Map((freshCustomers || []).map((customer) => [customer._id, customer]));
    const refreshedCategoryIds = new Set(details.map((detail) => String(detail.category.id)).filter((id) => categoryIds.includes(id)));
    const updated = await this.cache.mutate(scope, (current) => {
      const itemUpdatedAt = { ...(current.itemUpdatedAt || {}) };
      freshGroups.forEach((_group, id) => { itemUpdatedAt[`g:${id}`] = now; });
      refreshedCategoryIds.forEach((id) => { itemUpdatedAt[`c:${id}`] = now; });
      (current.customers || []).forEach((customer) => {
        if (freshCustomerById.has(customer._id)) {
          itemUpdatedAt[`u:${customer._id}`] = now;
        }
      });

      return this.prune({
        ...current,
        context: freshContext ? this.withFreshCategories(current.context, freshContext, refreshedCategoryIds) : current.context,
        categoryDetails: Object.fromEntries(Object.entries(current.categoryDetails || {}).map(([categoryId, detail]) => [
          categoryId,
          this.replaceGroups(detail, freshGroups),
        ])),
        customers: (current.customers || []).map((customer) => freshCustomerById.get(customer._id) ?? customer),
        stock: { ...(current.stock || {}), ...stock },
        itemUpdatedAt,
      });
    });

    if (!updated) {
      return { ...result, failed: result.failed + 1 };
    }

    result.categories = refreshedCategoryIds.size;
    result.products = freshGroups.size;
    result.customers = storedCustomerIds.filter((id) => freshCustomerById.has(id)).length;
    result.imagesFailed = await this.syncImages(updated);
    return result;
  }

  async downloadNewCategories(scope: CreateOrderCatalogScope): Promise<OfflineChangeResult> {
    const record = await this.cache.get(scope);
    if (!record) {
      return { changed: 0, failed: 0, imagesFailed: 0 };
    }

    const freshContext = await firstValueFrom(this.ordersService.getStorefrontProductsContext(scope.storeSlug));
    const knownIds = new Set(this.listContextCategories(record.context).map((category) => category.id));
    const newIds = this.listContextCategories(freshContext).map((category) => category.id).filter((id) => !knownIds.has(id));
    if (!newIds.length) {
      return { changed: 0, failed: 0, imagesFailed: 0 };
    }

    const fetched = await this.mapLimited(newIds, (id) => firstValueFrom(this.ordersService.getStorefrontCategoryProducts(scope.storeSlug, id)));
    const details = fetched.filter((detail): detail is ProductsTabCategoryDetail => !!detail);
    if (!details.length) {
      return { changed: 0, failed: newIds.length, imagesFailed: 0 };
    }

    const stock = await firstValueFrom(this.fetchStockLevels(this.toStockTargets(details)));
    const now = new Date().toISOString();
    const added = new Map(details.map((detail) => [String(detail.category.id), this.normalizeDetail(detail)]));
    const updated = await this.cache.mutate(scope, (current) => {
      const itemUpdatedAt = { ...(current.itemUpdatedAt || {}) };
      const categoryDetails = { ...(current.categoryDetails || {}) };
      for (const [id, detail] of added) {
        if (categoryDetails[id]) {
          continue;
        }
        categoryDetails[id] = detail;
        itemUpdatedAt[`c:${id}`] = now;
        detail.groups.forEach((group) => { itemUpdatedAt[`g:${group.id}`] = now; });
      }

      return {
        ...current,
        context: this.withNewCategories(current.context, freshContext, new Set(added.keys())),
        categoryDetails,
        stock: { ...(current.stock || {}), ...stock },
        itemUpdatedAt,
      };
    });

    return this.finish(updated, details.length, newIds.length - details.length);
  }

  async downloadNewProducts(scope: CreateOrderCatalogScope): Promise<OfflineChangeResult> {
    const record = await this.cache.get(scope);
    const categoryIds = Object.keys(record?.categoryDetails || {});
    if (!record || !categoryIds.length) {
      return { changed: 0, failed: 0, imagesFailed: 0 };
    }

    const fetched = await this.mapLimited(categoryIds, (id) => firstValueFrom(this.ordersService.getStorefrontCategoryProducts(scope.storeSlug, id)));
    const failedCategories = fetched.filter((detail) => !detail).length;
    const additions = new Map<string, ProductsTabCategoryDetail>();
    const newGroupIds = new Set<string>();
    fetched.forEach((detail, index) => {
      if (!detail) {
        return;
      }

      const categoryId = categoryIds[index];
      const known = new Set((record.categoryDetails[categoryId].groups || []).map((group) => group.id));
      const groups = (detail.groups || []).filter((group) => !known.has(group.id));
      if (!groups.length) {
        return;
      }

      const ids = new Set(groups.map((group) => group.id));
      additions.set(categoryId, { ...detail, groups, variants: (detail.variants || []).filter((variant) => ids.has(String(variant.groupId))) });
      groups.forEach((group) => newGroupIds.add(group.id));
    });
    if (!additions.size) {
      return { changed: 0, failed: failedCategories, imagesFailed: 0 };
    }

    const stock = await firstValueFrom(this.fetchStockLevels(this.toStockTargets([...additions.values()])));
    const now = new Date().toISOString();
    const updated = await this.cache.mutate(scope, (current) => {
      const itemUpdatedAt = { ...(current.itemUpdatedAt || {}) };
      const categoryDetails = { ...(current.categoryDetails || {}) };
      for (const [categoryId, addition] of additions) {
        const existing = categoryDetails[categoryId];
        if (!existing) {
          continue;
        }

        const known = new Set((existing.groups || []).map((group) => group.id));
        const groups = addition.groups.filter((group) => !known.has(group.id));
        const ids = new Set(groups.map((group) => group.id));
        categoryDetails[categoryId] = this.normalizeDetail({
          ...existing,
          groups: [...(existing.groups || []), ...groups],
          variants: [...(existing.variants || []), ...addition.variants.filter((variant) => ids.has(String(variant.groupId)))],
        });
        groups.forEach((group) => { itemUpdatedAt[`g:${group.id}`] = now; });
      }

      return { ...current, categoryDetails, stock: { ...(current.stock || {}), ...stock }, itemUpdatedAt };
    });

    return this.finish(updated, newGroupIds.size, failedCategories);
  }

  async downloadNewCustomers(scope: CreateOrderCatalogScope): Promise<OfflineChangeResult> {
    const record = await this.cache.get(scope);
    if (!record) {
      return { changed: 0, failed: 0, imagesFailed: 0 };
    }

    const fresh = await this.fetchAllCustomers();
    const known = new Set((record.customers || []).map((customer) => customer._id));
    const newCustomers = fresh.filter((customer) => !known.has(customer._id));
    if (!newCustomers.length) {
      return { changed: 0, failed: 0, imagesFailed: 0 };
    }

    const now = new Date().toISOString();
    const updated = await this.cache.mutate(scope, (current) => {
      const currentIds = new Set((current.customers || []).map((customer) => customer._id));
      const additions = newCustomers.filter((customer) => !currentIds.has(customer._id));
      const itemUpdatedAt = { ...(current.itemUpdatedAt || {}) };
      additions.forEach((customer) => { itemUpdatedAt[`u:${customer._id}`] = now; });
      return { ...current, customers: [...additions, ...(current.customers || [])], itemUpdatedAt };
    });

    return { changed: updated ? newCustomers.length : 0, failed: updated ? 0 : newCustomers.length, imagesFailed: 0 };
  }

  private async fetchAllCustomers(): Promise<CustomerDetail[]> {
    const customers: CustomerDetail[] = [];
    for (let page = 1; page <= CUSTOMER_MAX_PAGES; page++) {
      const response = await firstValueFrom(this.customerService.listCustomers(page, CUSTOMER_PAGE_SIZE));
      customers.push(...(response.data || []));
      if (!response.pagination?.hasMore) {
        break;
      }
    }
    return customers;
  }

  private toStockTargets(details: ProductsTabCategoryDetail[]): Map<string, StockTarget> {
    const targets = new Map<string, StockTarget>();
    for (const detail of details) {
      const tracked = new Set(
        (detail.groups || []).filter((group) => isVariantTrackedGroupType(group.groupType)).map((group) => group.id),
      );
      for (const variant of detail.variants || []) {
        const groupId = String(variant.groupId);
        targets.set(String(variant.id), { groupId, variantTracked: tracked.has(groupId) });
      }
    }
    return targets;
  }

  private withNewCategories(
    current: ProductsTabContext,
    fresh: ProductsTabContext,
    ids: Set<string>,
  ): ProductsTabContext {
    const collections = (current?.collections || []).map((collection) => ({ ...collection, categories: [...(collection.categories || [])] }));
    for (const freshCollection of fresh?.collections || []) {
      const added = (freshCollection.categories || []).filter((category) => ids.has(category.id));
      if (!added.length) {
        continue;
      }

      const local = collections.find((collection) => collection.id === freshCollection.id);
      if (local) {
        local.categories.push(...added);
      } else {
        collections.push({ ...freshCollection, categories: added });
      }
    }

    const localOthers = current?.others?.categories || [];
    const knownOthers = new Set(localOthers.map((category) => category.id));
    const addedOthers = (fresh?.others?.categories || []).filter((category) => ids.has(category.id) && !knownOthers.has(category.id));
    return {
      collections,
      others: { key: current?.others?.key ?? fresh?.others?.key ?? 'others', categories: [...localOthers, ...addedOthers] },
    };
  }

  fetchStockLevels(targets: Map<string, StockTarget>): Observable<Record<string, OfflineStockEntry>> {
    const variantIds = [...targets.keys()];
    if (!variantIds.length) {
      return of({});
    }

    const chunks: string[][] = [];
    for (let index = 0; index < variantIds.length; index += STOCK_CHUNK_SIZE) {
      chunks.push(variantIds.slice(index, index + STOCK_CHUNK_SIZE));
    }

    return forkJoin(chunks.map((chunk) => this.ordersService.checkStock({
      items: chunk.map((variantId) => ({ variantId, quantity: 1 })),
    }))).pipe(
      map((responses) => responses.reduce<Record<string, OfflineStockEntry>>((result, response) => {
        for (const item of response.data?.items || []) {
          const variantId = String(item.variantId);
          const target = targets.get(variantId);
          result[variantId] = {
            groupId: target?.groupId || '',
            availableQtyInBase: Number(item.availableQtyInBase || 0),
            convertedQtyInBase: Number(item.convertedQtyInBase || 0),
            variantTracked: target?.variantTracked ?? false,
          };
        }
        return result;
      }, {})),
    );
  }

  private async finish(
    record: CreateOrderCatalogCacheRecord | null,
    changed: number,
    failed: number,
  ): Promise<OfflineChangeResult> {
    if (!record) {
      return { changed: 0, failed: changed + failed, imagesFailed: 0 };
    }

    return { changed, failed, imagesFailed: await this.syncImages(record) };
  }

  private async syncImages(record: CreateOrderCatalogCacheRecord): Promise<number> {
    const config = record.tenantConfig?.createOrderConfig;
    if (!config) {
      return 0;
    }

    try {
      const targets = this.cache.collectImageTargets(record, {
        categories: config.syncCategoryImages === true,
        products: config.syncProductImages === true,
        productMode: config.productImageSyncMode ?? 'THUMBNAIL',
      });
      const result = await this.cache.syncImages(targets);
      this.cache.releaseImageUrls(await this.cache.loadImageUrls());
      return result.failed;
    } catch {
      return 0;
    }
  }

  private async mapLimited<T, R>(items: T[], task: (item: T) => Promise<R>): Promise<Array<R | null>> {
    const results: Array<R | null> = items.map(() => null);
    let next = 0;
    const worker = async (): Promise<void> => {
      while (next < items.length) {
        const index = next++;
        try {
          results[index] = await task(items[index]);
        } catch {
          results[index] = null;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(UPDATE_CONCURRENCY, items.length) }, worker));
    return results;
  }

  private listContextCategories(context: ProductsTabContext): Array<{ id: string; name: string }> {
    const categories = new Map<string, { id: string; name: string }>();
    const add = (category: { id: string; name: string }) => {
      const id = String(category.id || '').trim();
      if (id && !categories.has(id)) {
        categories.set(id, { id, name: category.name });
      }
    };
    (context?.collections || []).forEach((collection) => (collection.categories || []).forEach(add));
    (context?.others?.categories || []).forEach(add);
    return [...categories.values()];
  }

  private withoutCategories(context: ProductsTabContext, ids: Set<string>): ProductsTabContext {
    return {
      collections: (context?.collections || []).map((collection) => ({
        ...collection,
        categories: (collection.categories || []).filter((category) => !ids.has(category.id)),
      })),
      others: {
        key: context?.others?.key ?? 'others',
        categories: (context?.others?.categories || []).filter((category) => !ids.has(category.id)),
      },
    };
  }

  private withFreshCategories(
    current: ProductsTabContext,
    fresh: ProductsTabContext,
    ids: Set<string>,
  ): ProductsTabContext {
    const freshById = new Map(this.listContextCategoriesWithImage(fresh).map((category) => [category.id, category]));
    const replace = <C extends { id: string }>(categories: C[]): C[] => categories.map((category) => (
      ids.has(category.id) ? ((freshById.get(category.id) as unknown as C | undefined) ?? category) : category
    ));

    return {
      collections: (current?.collections || []).map((collection) => ({ ...collection, categories: replace(collection.categories || []) })),
      others: { key: current?.others?.key ?? 'others', categories: replace(current?.others?.categories || []) },
    };
  }

  private listContextCategoriesWithImage(context: ProductsTabContext): Array<{ id: string; name: string; imageUrl?: string }> {
    return [
      ...(context?.collections || []).flatMap((collection) => collection.categories || []),
      ...(context?.others?.categories || []),
    ];
  }

  private replaceGroups(
    detail: ProductsTabCategoryDetail,
    freshById: Map<string, StorefrontGroupDetail>,
  ): ProductsTabCategoryDetail {
    if (!(detail.groups || []).some((group) => freshById.has(group.id))) {
      return detail;
    }

    const groups = detail.groups.map((group) => {
      const fresh = freshById.get(group.id);
      return fresh
        ? {
            ...group,
            name: fresh.name,
            imageUrl: fresh.imageUrl,
            groupType: fresh.groupType,
            baseUnitId: fresh.baseUnitId,
            allowedUnits: fresh.allowedUnits,
            variantCount: fresh.variants.length,
          }
        : group;
    });

    let variants = [...(detail.variants || [])];
    for (const group of groups) {
      const fresh = freshById.get(group.id);
      if (!fresh) {
        continue;
      }

      const index = variants.findIndex((variant) => String(variant.groupId) === group.id);
      variants = variants.filter((variant) => String(variant.groupId) !== group.id);
      variants.splice(
        index < 0 ? variants.length : index,
        0,
        ...fresh.variants.map((variant) => ({
          ...variant,
          groupId: variant.groupId || fresh.id,
          groupName: variant.groupName || fresh.name,
          groupImageUrl: variant.groupImageUrl ?? fresh.imageUrl,
        })),
      );
    }

    return this.normalizeDetail({ ...detail, groups, variants });
  }

  private normalizeDetail(detail: ProductsTabCategoryDetail): ProductsTabCategoryDetail {
    return {
      ...detail,
      pagination: { ...detail.pagination, total: (detail.variants || []).length, hasMore: false },
    };
  }

  private prune(record: CreateOrderCatalogCacheRecord): CreateOrderCatalogCacheRecord {
    const variantIds = new Set<string>();
    const groupIds = new Set<string>();
    const categoryIds = new Set(Object.keys(record.categoryDetails || {}));
    for (const detail of Object.values(record.categoryDetails || {})) {
      (detail.groups || []).forEach((group) => groupIds.add(group.id));
      (detail.variants || []).forEach((variant) => variantIds.add(String(variant.id)));
    }
    const customerIds = new Set((record.customers || []).map((customer) => customer._id));

    return {
      ...record,
      stock: Object.fromEntries(Object.entries(record.stock || {}).filter(([variantId]) => variantIds.has(variantId))),
      itemUpdatedAt: Object.fromEntries(Object.entries(record.itemUpdatedAt || {}).filter(([key]) => {
        const id = key.slice(2);
        if (key.startsWith('c:')) {
          return categoryIds.has(id);
        }
        if (key.startsWith('g:')) {
          return groupIds.has(id);
        }
        return !key.startsWith('u:') || customerIds.has(id);
      })),
    };
  }
}
