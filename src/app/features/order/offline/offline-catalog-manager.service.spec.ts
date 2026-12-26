import { provideZonelessChangeDetection } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { of } from 'rxjs';

import { CustomerEngagementService } from '../../customer/customer-engagement.service';
import {
  CreateOrderCatalogCacheService,
  CreateOrderCatalogScope,
  CreateOrderCatalogSnapshot,
} from '../new-care-order/create-order-catalog-cache.service';
import { OrdersService, ProductsTabCategoryDetail, ProductsTabContext } from '../orders/orders.service';
import { OfflineCatalogManagerService } from './offline-catalog-manager.service';

describe('OfflineCatalogManagerService', () => {
  let service: OfflineCatalogManagerService;
  let cache: CreateOrderCatalogCacheService;
  let scope: CreateOrderCatalogScope;
  let ordersSpy: jasmine.SpyObj<OrdersService>;
  let customersSpy: jasmine.SpyObj<CustomerEngagementService>;

  const context: ProductsTabContext = {
    collections: [{
      id: 'collection-1',
      name: 'Featured',
      categories: [{ id: 'cat-1', name: 'Shirts' }, { id: 'cat-2', name: 'Jeans' }],
    }],
    others: { key: 'others', categories: [] },
  };

  const variant = (id: string, groupId: string, price: number) => ({
    id,
    groupId,
    groupName: groupId,
    name: id,
    quantity: 1,
    unitId: 'unit',
    convertedQuantity: 1,
    effectivePrice: { sellingPrice: price },
    status: 'ACTIVE' as const,
  });

  const detail = (id: string, name: string, groupId: string, variantIds: string[]): ProductsTabCategoryDetail => ({
    category: { id, name },
    groups: [{ id: groupId, name: groupId, variantCount: variantIds.length, groupType: 'ATTRIBUTE' }],
    activeGroupId: groupId,
    variants: variantIds.map((variantId, index) => variant(variantId, groupId, 100 + index * 50)),
    pagination: { page: 1, limit: 100, total: variantIds.length, hasMore: false, totalPages: 1 },
  });

  const snapshot = (): CreateOrderCatalogSnapshot => ({
    context,
    categoryDetails: {
      'cat-1': detail('cat-1', 'Shirts', 'group-a', ['a-1', 'a-2']),
      'cat-2': detail('cat-2', 'Jeans', 'group-b', ['b-1']),
    },
    packs: [],
    customers: [
      { _id: 'cust-1', name: 'Asha', phone: '9000000001', status: 'ACTIVE' },
      { _id: 'offline-cust', name: 'Ravi', phone: '9000000002', status: 'ACTIVE' },
    ],
    offers: [],
    paymentOptions: null,
    businessProfile: null,
    billTemplates: { assignments: [], templates: [] },
    tenantConfig: null,
    taxProfiles: [],
    groupTaxProfiles: {},
    stock: {
      'a-1': { groupId: 'group-a', availableQtyInBase: 4, convertedQtyInBase: 1, variantTracked: true },
      'a-2': { groupId: 'group-a', availableQtyInBase: 6, convertedQtyInBase: 1, variantTracked: true },
      'b-1': { groupId: 'group-b', availableQtyInBase: 3, convertedQtyInBase: 1, variantTracked: true },
    },
    holdingOrders: [],
    session: null,
    orderCount: null,
  });

  beforeEach(async () => {
    ordersSpy = jasmine.createSpyObj<OrdersService>('OrdersService', [
      'getStorefrontProductsContext',
      'getStorefrontCategoryProducts',
      'checkStock',
    ]);
    customersSpy = jasmine.createSpyObj<CustomerEngagementService>('CustomerEngagementService', ['listCustomers']);
    TestBed.configureTestingModule({
      providers: [
        provideZonelessChangeDetection(),
        { provide: OrdersService, useValue: ordersSpy },
        { provide: CustomerEngagementService, useValue: customersSpy },
      ],
    });
    service = TestBed.inject(OfflineCatalogManagerService);
    cache = TestBed.inject(CreateOrderCatalogCacheService);
    scope = { tenantId: `tenant-${crypto.randomUUID()}`, storeSlug: 'store-a' };
    await cache.replace(scope, snapshot());
  });

  afterEach(async () => {
    await cache.clear(scope);
  });

  it('lists categories, products and customers stored offline', async () => {
    const overview = await service.loadOverview(scope);

    expect(overview?.categories.map((item) => [item.name, item.productCount])).toEqual([['Shirts', 1], ['Jeans', 1]]);
    const shirt = overview?.products.find((item) => item.id === 'group-a');
    expect(shirt?.variantCount).toBe(2);
    expect(shirt?.minPrice).toBe(100);
    expect(shirt?.maxPrice).toBe(150);
    expect(shirt?.stock).toBe(10);
    expect(overview?.customers.find((item) => item.id === 'offline-cust')?.pendingSync).toBeTrue();
  });

  it('deletes a category with its products, stock and context entry', async () => {
    const result = await service.deleteCategories(scope, ['cat-1']);
    const record = await cache.get(scope);

    expect(result.changed).toBe(1);
    expect(record?.categoryDetails['cat-1']).toBeUndefined();
    expect(record?.categoryDetails['cat-2']).toBeDefined();
    expect(record?.context.collections[0].categories.map((category) => category.id)).toEqual(['cat-2']);
    expect(Object.keys(record?.stock ?? {})).toEqual(['b-1']);
  });

  it('deletes a product and keeps the category item count in sync', async () => {
    await service.deleteProducts(scope, ['group-a']);
    const record = await cache.get(scope);

    expect(record?.categoryDetails['cat-1'].groups).toEqual([]);
    expect(record?.categoryDetails['cat-1'].variants).toEqual([]);
    expect(record?.categoryDetails['cat-1'].pagination.total).toBe(0);
    expect(Object.keys(record?.stock ?? {})).toEqual(['b-1']);
  });

  it('never deletes customers that are waiting to sync', async () => {
    await service.deleteCustomers(scope, ['cust-1', 'offline-cust']);
    const record = await cache.get(scope);

    expect(record?.customers.map((customer) => customer._id)).toEqual(['offline-cust']);
  });

  describe('download new', () => {
    const stockResponse = (...variantIds: string[]) => of({
      data: { items: variantIds.map((variantId) => ({ variantId, availableQtyInBase: 7, convertedQtyInBase: 1 })) },
    }) as never;

    it('adds only customers that are not stored yet and keeps existing ones', async () => {
      customersSpy.listCustomers.and.returnValue(of({
        data: [
          { _id: 'cust-1', name: 'Asha', phone: '9000000001', status: 'ACTIVE' },
          { _id: 'cust-9', name: 'Meena', phone: '9000000009', status: 'ACTIVE' },
        ],
        pagination: { hasMore: false },
      }) as never);

      const result = await service.downloadNewCustomers(scope);
      const record = await cache.get(scope);

      expect(result.changed).toBe(1);
      expect(record?.customers.map((customer) => customer._id)).toEqual(['cust-9', 'cust-1', 'offline-cust']);
      expect(record?.itemUpdatedAt?.['u:cust-9']).toBeTruthy();
    });

    it('reports nothing new when every customer is stored', async () => {
      customersSpy.listCustomers.and.returnValue(of({
        data: [{ _id: 'cust-1', name: 'Asha', phone: '9000000001', status: 'ACTIVE' }],
        pagination: { hasMore: false },
      }) as never);

      expect(await service.downloadNewCustomers(scope)).toEqual({ changed: 0, failed: 0, imagesFailed: 0 });
    });

    it('downloads a new category with its products, stock and context entry', async () => {
      ordersSpy.getStorefrontProductsContext.and.returnValue(of({
        collections: [{
          id: 'collection-1',
          name: 'Featured',
          categories: [{ id: 'cat-1', name: 'Shirts' }, { id: 'cat-2', name: 'Jeans' }, { id: 'cat-3', name: 'Caps' }],
        }],
        others: { key: 'others', categories: [] },
      }));
      ordersSpy.getStorefrontCategoryProducts.and.callFake((_slug, id) => of(detail(id, 'Caps', 'group-c', ['c-1'])));
      ordersSpy.checkStock.and.returnValue(stockResponse('c-1'));

      const result = await service.downloadNewCategories(scope);
      const record = await cache.get(scope);

      expect(result.changed).toBe(1);
      expect(ordersSpy.getStorefrontCategoryProducts).toHaveBeenCalledTimes(1);
      expect(Object.keys(record?.categoryDetails ?? {})).toEqual(['cat-1', 'cat-2', 'cat-3']);
      expect(record?.context.collections[0].categories.map((category) => category.id)).toEqual(['cat-1', 'cat-2', 'cat-3']);
      expect(record?.stock['c-1'].availableQtyInBase).toBe(7);
      expect(record?.stock['a-1'].availableQtyInBase).toBe(4);
    });

    it('downloads only products that are new inside stored categories', async () => {
      ordersSpy.getStorefrontCategoryProducts.and.callFake((_slug, id) => {
        if (id !== 'cat-1') {
          return of(detail('cat-2', 'Jeans', 'group-b', ['b-1']));
        }

        const fresh = detail('cat-1', 'Shirts', 'group-a', ['a-1', 'a-2']);
        const extra = detail('cat-1', 'Shirts', 'group-n', ['n-1']);
        return of({ ...fresh, groups: [...fresh.groups, ...extra.groups], variants: [...fresh.variants, ...extra.variants] });
      });
      ordersSpy.checkStock.and.returnValue(stockResponse('n-1'));

      const result = await service.downloadNewProducts(scope);
      const record = await cache.get(scope);

      expect(result.changed).toBe(1);
      expect(record?.categoryDetails['cat-1'].groups.map((group) => group.id)).toEqual(['group-a', 'group-n']);
      expect(record?.categoryDetails['cat-1'].variants.map((item) => item.id)).toEqual(['a-1', 'a-2', 'n-1']);
      expect(record?.categoryDetails['cat-2'].groups.length).toBe(1);
      expect(record?.stock['n-1'].availableQtyInBase).toBe(7);
    });

    it('combines new categories, products and customers in one call', async () => {
      ordersSpy.getStorefrontProductsContext.and.returnValue(of(context));
      ordersSpy.getStorefrontCategoryProducts.and.callFake((_slug, id) => of(
        id === 'cat-1' ? detail('cat-1', 'Shirts', 'group-a', ['a-1', 'a-2']) : detail('cat-2', 'Jeans', 'group-b', ['b-1']),
      ));
      customersSpy.listCustomers.and.returnValue(of({
        data: [{ _id: 'cust-9', name: 'Meena', phone: '9000000009', status: 'ACTIVE' }],
        pagination: { hasMore: false },
      }) as never);

      const result = await service.downloadAllNew(scope);

      expect(result).toEqual({ categories: 0, products: 0, customers: 1, failed: 0, imagesFailed: 0 });
    });
  });

  describe('update all stored', () => {
    it('refreshes stored products, stock and customers but keeps deleted products deleted', async () => {
      await service.deleteProducts(scope, ['group-b']);
      ordersSpy.getStorefrontProductsContext.and.returnValue(of(context));
      ordersSpy.getStorefrontCategoryProducts.and.callFake((_slug, id) => of(
        id === 'cat-1'
          ? { ...detail('cat-1', 'Shirts', 'group-a', ['a-1', 'a-2', 'a-3']) }
          : detail('cat-2', 'Jeans', 'group-b', ['b-1']),
      ));
      ordersSpy.checkStock.and.returnValue(of({
        data: { items: ['a-1', 'a-2', 'a-3'].map((variantId) => ({ variantId, availableQtyInBase: 9, convertedQtyInBase: 1 })) },
      }) as never);
      customersSpy.listCustomers.and.returnValue(of({
        data: [{ _id: 'cust-1', name: 'Asha K', phone: '9000000001', status: 'ACTIVE' }],
        pagination: { hasMore: false },
      }) as never);

      const result = await service.updateAllStored(scope);
      const record = await cache.get(scope);

      expect(result).toEqual({ categories: 2, products: 1, customers: 1, failed: 0, imagesFailed: 0 });
      expect(record?.categoryDetails['cat-1'].variants.map((item) => item.id)).toEqual(['a-1', 'a-2', 'a-3']);
      expect(record?.categoryDetails['cat-2'].groups).toEqual([]);
      expect(record?.stock['a-3'].availableQtyInBase).toBe(9);
      expect(record?.stock['b-1']).toBeUndefined();
      expect(record?.customers.find((customer) => customer._id === 'cust-1')?.name).toBe('Asha K');
      expect(record?.customers.some((customer) => customer._id === 'offline-cust')).toBeTrue();
    });
  });
});
