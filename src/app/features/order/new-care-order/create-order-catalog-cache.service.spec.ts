import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';

import { ProductsTabCategoryDetail, ProductsTabContext } from '../orders/orders.service';
import {
  CreateOrderCatalogCacheService,
  CreateOrderCatalogScope,
  CreateOrderCatalogSnapshot,
} from './create-order-catalog-cache.service';

describe('CreateOrderCatalogCacheService', () => {
  let service: CreateOrderCatalogCacheService;
  let scope: CreateOrderCatalogScope;

  const context: ProductsTabContext = {
    collections: [{
      id: 'collection-1',
      name: 'Featured',
      categories: [{ id: 'category-1', name: 'Dairy', imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/dairy.jpg' }],
    }],
    others: { key: 'others', categories: [] },
  };

  const detail: ProductsTabCategoryDetail = {
    category: { id: 'category-1', name: 'Dairy' },
    groups: [{ id: 'group-1', name: 'Milk', variantCount: 1, imageUrl: 'https://res.cloudinary.com/demo/image/upload/v1/milk.jpg' }],
    activeGroupId: 'group-1',
    variants: [{
      id: 'variant-1',
      groupId: 'group-1',
      groupName: 'Milk',
      name: 'One litre milk',
      quantity: 1,
      unitId: 'unit-1',
      unitSymbol: 'L',
      convertedQuantity: 1,
      effectivePrice: { sellingPrice: 50, anchorPrice: 55 },
      status: 'ACTIVE',
      images: [
        { url: 'https://res.cloudinary.com/demo/image/upload/v1/milk-1.jpg' },
        { url: 'https://res.cloudinary.com/demo/image/upload/v1/milk-2.jpg' },
        { url: 'https://res.cloudinary.com/demo/video/upload/v1/milk.mp4', mediaType: 'VIDEO' },
      ],
    }],
    pagination: { page: 1, limit: 100, total: 1, hasMore: false, totalPages: 1 },
  };

  const snapshot = (overrides: Partial<CreateOrderCatalogSnapshot> = {}): CreateOrderCatalogSnapshot => ({
    context,
    categoryDetails: { 'category-1': detail },
    packs: [],
    customers: [],
    offers: [],
    paymentOptions: null,
    businessProfile: null,
    billTemplates: { assignments: [], templates: [] },
    tenantConfig: null,
    taxProfiles: [],
    groupTaxProfiles: {},
    stock: {},
    holdingOrders: [],
    session: null,
    orderCount: null,
    ...overrides,
  });

  beforeEach(() => {
    TestBed.configureTestingModule({ providers: [provideZonelessChangeDetection()] });
    service = TestBed.inject(CreateOrderCatalogCacheService);
    scope = {
      tenantId: `tenant-${crypto.randomUUID()}`,
      storeSlug: 'store-a',
    };
  });

  afterEach(async () => {
    await service.clear(scope);
  });

  it('stores and restores a complete catalog with Last Updated metadata', async () => {
    const saved = await service.replace(scope, snapshot());
    const restored = await service.get(scope);

    expect(saved.lastUpdated).toBeTruthy();
    expect(restored?.context).toEqual(context);
    expect(restored?.categoryDetails['category-1']).toEqual(detail);
    expect(restored?.lastUpdated).toBe(saved.lastUpdated);
  });

  it('stores the order-sync reference data alongside the catalog', async () => {
    await service.replace(scope, snapshot({
      groupTaxProfiles: { 'group-1': 'tax-1' },
      stock: { 'variant-1': { groupId: 'group-1', availableQtyInBase: 12, convertedQtyInBase: 1 } },
      orderCount: 42,
    }));

    const restored = await service.get(scope);

    expect(restored?.groupTaxProfiles).toEqual({ 'group-1': 'tax-1' });
    expect(restored?.stock['variant-1'].availableQtyInBase).toBe(12);
    expect(restored?.orderCount).toBe(42);
    expect(restored?.holdingOrders).toEqual([]);
  });

  it('deducts stock per variant for variant-tracked groups and per group otherwise', async () => {
    await service.replace(scope, snapshot({
      stock: {
        'attr-1': { groupId: 'group-a', availableQtyInBase: 5, convertedQtyInBase: 1, variantTracked: true },
        'attr-2': { groupId: 'group-a', availableQtyInBase: 5, convertedQtyInBase: 1, variantTracked: true },
        'meas-1': { groupId: 'group-m', availableQtyInBase: 10, convertedQtyInBase: 1 },
        'meas-2': { groupId: 'group-m', availableQtyInBase: 10, convertedQtyInBase: 2 },
      },
    }));

    await service.deductStock(scope, [
      { variantId: 'attr-1', quantity: 2 },
      { variantId: 'meas-2', quantity: 3 },
    ]);

    const stock = (await service.get(scope))?.stock;
    expect(stock?.['attr-1'].availableQtyInBase).toBe(3);
    expect(stock?.['attr-2'].availableQtyInBase).toBe(5);
    expect(stock?.['meas-1'].availableQtyInBase).toBe(4);
    expect(stock?.['meas-2'].availableQtyInBase).toBe(4);
  });

  it('isolates catalogs by tenant and store', async () => {
    await service.replace(scope, snapshot());

    expect(await service.get({ ...scope, tenantId: 'another-tenant' })).toBeNull();
    expect(await service.get({ ...scope, storeSlug: 'another-store' })).toBeNull();
  });

  it('clears only the selected catalog scope', async () => {
    const secondScope = { ...scope, storeSlug: 'store-b' };
    await service.replace(scope, snapshot());
    await service.replace(secondScope, snapshot());

    await service.clear(scope);

    expect(await service.get(scope)).toBeNull();
    expect(await service.get(secondScope)).not.toBeNull();
    await service.clear(secondScope);
  });

  describe('collectImageTargets', () => {
    const urlBase = 'https://res.cloudinary.com/demo/image/upload/v1';

    it('returns nothing when category and product image sync are off', async () => {
      const record = await service.replace(scope, snapshot());

      expect(service.collectImageTargets(record, { categories: false, products: false, productMode: 'ALL_IMAGES' })).toEqual([]);
    });

    it('collects only category thumbnails when product sync is off', async () => {
      const record = await service.replace(scope, snapshot());

      expect(service.collectImageTargets(record, { categories: true, products: false, productMode: 'ALL_IMAGES' }))
        .toEqual([{ url: `${urlBase}/dairy.jpg`, size: 'THUMB' }]);
    });

    it('collects one thumbnail per sellable item in thumbnail mode', async () => {
      const record = await service.replace(scope, snapshot());

      expect(service.collectImageTargets(record, { categories: false, products: true, productMode: 'THUMBNAIL' }))
        .toEqual([{ url: `${urlBase}/milk-1.jpg`, size: 'THUMB' }]);
    });

    it('collects group image and first photo in first image mode', async () => {
      const record = await service.replace(scope, snapshot());
      const urls = service
        .collectImageTargets(record, { categories: false, products: true, productMode: 'FIRST_IMAGE' })
        .map((target) => target.url);

      expect(urls).toEqual([`${urlBase}/milk.jpg`, `${urlBase}/milk-1.jpg`]);
    });

    it('collects every photo but never videos in all images mode', async () => {
      const record = await service.replace(scope, snapshot());
      const urls = service
        .collectImageTargets(record, { categories: false, products: true, productMode: 'ALL_IMAGES' })
        .map((target) => target.url);

      expect(urls).toEqual([`${urlBase}/milk.jpg`, `${urlBase}/milk-1.jpg`, `${urlBase}/milk-2.jpg`]);
    });
  });
});
