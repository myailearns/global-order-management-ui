import { Injectable, inject } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { Observable, from, map, reduce } from 'rxjs';
import { concatMap } from 'rxjs/operators';

import { environment } from '../../../../environments/environment';
import { AuthSessionService } from '../../../core/auth/auth-session.service';

export interface PaginationMeta {
  page: number;
  limit: number;
  total: number;
  hasMore: boolean;
  totalPages: number;
  canLoadAll: boolean;
  tenantPlan?: string;
}

export interface ApiPaginated<T> {
  success: boolean;
  message?: string;
  data: T[];
  pagination: PaginationMeta;
}

export interface ApiSuccess<T> {
  success: boolean;
  message?: string;
  data: T;
}

export interface GroupResolvedField {
  fieldId: string;
  key: string;
  type: 'NUMBER' | 'PERCENTAGE';
  value: number;
}

export interface Group {
  _id: string;
  name: string;
  description?: string;
  barcodeValueSourceOverride?: 'VENBUZ_GENERATED' | 'SKU' | 'MANUAL' | null;
  categoryId?: string;
  groupType?: 'MEASURED' | 'ATTRIBUTE' | 'HYBRID';
  fieldGroupId?: string;
  fieldGroupVersion?: number;
  resolvedFields?: GroupResolvedField[];
  excludedFieldKeys?: string[];
  formula?: {
    sellingPrice?: string;
    anchorPrice?: string;
    actualPrice?: string;
  };
  optionAxes?: Array<{
    key: string;
    label: string;
    values: string[];
  }>;
  baseUnitId: string;
  allowedUnitIds: string[];
  status: 'ACTIVE' | 'INACTIVE';
}

export interface VariantCombinationItem {
  combinationKey: string;
  quantity: number;
  unitId: string;
  optionSelections: Array<{
    key: string;
    label: string;
    value: string;
  }>;
  enabled: boolean;
  exists: boolean;
  name: string;
}

export interface VariantCombinationPreview {
  groupId: string;
  groupType: 'MEASURED' | 'ATTRIBUTE' | 'HYBRID';
  total: number;
  items: VariantCombinationItem[];
}

export interface Unit {
  _id: string;
  name: string;
  symbol: string;
  status: 'ACTIVE' | 'INACTIVE';
}

export interface Variant {
  _id: string;
  tenantId?: string;
  groupId: string;
  name: string;
  sku?: string | null;
  barcode?: string | null;
  itemType: 'INDIVIDUAL' | 'PACK';
  quantity: number;
  unitId: string;
  convertedQuantity: number;
  variantDescription?: string;
  useOnlyVariantMedia?: boolean;
  useOnlyVariantDescription?: boolean;
  effectiveDescription?: string;
  effectiveMediaCount?: number;
  effectiveMediaSource?: 'NONE' | 'GROUP_ONLY' | 'VARIANT_ONLY' | 'GROUP_AND_VARIANT';
  optionSelections?: Array<{
    key: string;
    label: string;
    value: string;
  }>;
  fieldOverrides?: Record<string, number>;
  additionalPrice?: number;
  additionalPriceReason?: string | null;
  price: {
    sellingPrice: number;
    anchorPrice: number;
    actualPrice?: number;
  };
  pricingMode: 'FORMULA' | 'OVERRIDE';
  override?: {
    fixedSellingPrice?: number | null;
    discountType: 'PERCENT' | 'AMOUNT';
    discountValue: number;
    finalAnchorPrice?: number | null;
    reason?: string | null;
  } | null;
  effectivePrice?: {
    sellingPrice: number;
    anchorPrice: number;
    actualPrice?: number;
  };
  status: 'ACTIVE' | 'INACTIVE';
  updatedAt: string;
}

export interface CreateVariantsPayload {
  groupId: string;
  variants: Array<{
    name?: string;
    sku?: string;
    barcode?: string;
    itemType?: 'INDIVIDUAL' | 'PACK';
    quantity: number;
    unitId: string;
    optionSelections?: Array<{
      key: string;
      label: string;
      value: string;
    }>;
    fieldOverrides?: Record<string, number>;
    additionalPrice?: number;
    additionalPriceReason?: string;
    pricingMode?: 'FORMULA' | 'OVERRIDE';
    fixedSellingPrice?: number;
    discountType?: 'PERCENT' | 'AMOUNT';
    discountValue?: number;
    finalAnchorPrice?: number | null;
    reason?: string;
    combinationKey?: string;
    variantDescription?: string;
    useOnlyVariantMedia?: boolean;
    useOnlyVariantDescription?: boolean;
  }>;
}

export interface UpdateVariantPayload {
  name?: string;
  sku?: string | null;
  barcode?: string | null;
  itemType?: 'INDIVIDUAL' | 'PACK';
  quantity: number;
  unitId: string;
  status?: 'ACTIVE' | 'INACTIVE';
  additionalPrice?: number;
  additionalPriceReason?: string;
  fieldOverrides?: Record<string, number>;
  pricingMode?: 'FORMULA' | 'OVERRIDE';
  fixedSellingPrice?: number;
  discountType?: 'PERCENT' | 'AMOUNT';
  discountValue?: number;
  finalAnchorPrice?: number | null;
  reason?: string;
  clearOverride?: boolean;
  variantDescription?: string;
  useOnlyVariantMedia?: boolean;
  useOnlyVariantDescription?: boolean;
}

export interface VariantPricePreview {
  convertedQuantity: number;
  sellingPrice: number;
  anchorPrice: number;
}

export interface TargetMarginPreview {
  targetMarginPercent: number;
  unitCost: number;
  recommendedSellingPrice: number;
  expectedMarginPercent: number;
  currentMarginPercent?: number | null;
  costing?: {
    effectiveCostPerBaseUnit: number;
    convertedQuantity: number;
    estimatedUnitCost: number;
  };
}

export interface ManualPriceUpdatePayload {
  scope: 'VARIANT' | 'GROUP';
  reason: string;
  variantId?: string;
  fixedSellingPrice?: number;
  groupId?: string;
  adjustmentType?: 'AMOUNT' | 'PERCENT';
  adjustmentValue?: number;
}

export interface ManualPriceUpdateResult {
  scope: 'VARIANT' | 'GROUP';
  updatedCount: number;
  variantId?: string;
  groupId?: string;
  historyCount?: number;
  adjustmentType?: 'AMOUNT' | 'PERCENT';
  adjustmentValue?: number;
}

export interface BarcodeGenerationResult {
  results: Array<{
    status: 'GENERATED' | 'REGENERATED' | 'SKIPPED';
    reason?: string;
    variant: Variant;
  }>;
  generated: number;
  skipped: number;
}

export interface BarcodeMutationResult {
  status: 'GENERATED' | 'REGENERATED' | 'SKIPPED';
  reason?: string;
  variant: Variant;
}

export interface SkuGenerationResult {
  results: Array<{
    status: 'GENERATED' | 'REGENERATED' | 'SKIPPED';
    reason?: string;
    variant: Variant;
  }>;
  generated: number;
  skipped: number;
}

export interface SkuMutationResult {
  status: 'GENERATED' | 'REGENERATED' | 'SKIPPED';
  reason?: string;
  variant: Variant;
}

@Injectable({
  providedIn: 'root',
})
export class VariantsService {
  private readonly http = inject(HttpClient);
  private readonly authSession = inject(AuthSessionService);

  private readonly variantsUrl = `${environment.apiBaseUrl}/variants`;
  private readonly groupsUrl = `${environment.apiBaseUrl}/groups`;
  private readonly unitsUrl = `${environment.apiBaseUrl}/units`;

  private get tenantHeaders(): Record<string, string> {
    const headers = this.authSession.getTenantHeaders();
    if (!headers['x-tenant-id']) {
      try {
        const raw = localStorage.getItem('gom-auth-session');
        const session = raw ? JSON.parse(raw) : null;
        if (session?.actorType === 'tenant' && session?.tenantId) {
          return {
            'x-tenant-id': session.tenantId,
            'x-user-id': session.userId || '',
            'x-actor-id': session.userId || '',
          };
        }
      } catch {
        // ignore parse errors
      }
    }
    return headers;
  }

  listVariants(
    groupId?: string,
    page?: number,
    limit?: number,
    status?: 'ACTIVE' | 'INACTIVE',
    search?: string,
    sortBy?: string,
    order?: 'asc' | 'desc'
  ): Observable<ApiPaginated<Variant>> {
    const params = new URLSearchParams();
    if (groupId) params.set('groupId', groupId);
    if (page) params.set('page', String(page));
    if (limit) params.set('limit', String(limit));
    if (status) params.set('status', status);
    if (search) params.set('search', search);
    if (sortBy) params.set('sortBy', sortBy);
    if (order) params.set('order', order);

    const query = params.toString();
    const url = query ? `${this.variantsUrl}?${query}` : this.variantsUrl;
    return this.http.get<ApiPaginated<Variant>>(url, { headers: this.tenantHeaders });
  }

  createVariants(payload: CreateVariantsPayload): Observable<ApiSuccess<Variant[]>> {
    return this.http.post<ApiSuccess<Variant[]>>(this.variantsUrl, payload, { headers: this.tenantHeaders });
  }

  createVariantsInBatches(
    groupId: string,
    variants: CreateVariantsPayload['variants'],
    batchSize = 10,
  ): Observable<Variant[]> {
    const batches: CreateVariantsPayload['variants'][] = [];
    for (let index = 0; index < variants.length; index += batchSize) {
      batches.push(variants.slice(index, index + batchSize));
    }

    if (!batches.length) {
      return from([] as Variant[]).pipe(reduce((acc, item) => [...acc, item], [] as Variant[]));
    }

    return from(batches).pipe(
      concatMap((batch) => this.createVariants({ groupId, variants: batch }).pipe(
        map((response) => response.data || []),
      )),
      reduce((all, batchResult) => [...all, ...batchResult], [] as Variant[]),
    );
  }

  updateVariant(id: string, payload: UpdateVariantPayload): Observable<ApiSuccess<Variant>> {
    return this.http.put<ApiSuccess<Variant>>(`${this.variantsUrl}/${id}`, payload, { headers: this.tenantHeaders });
  }

  generateVariantBarcode(variantId: string): Observable<ApiSuccess<BarcodeGenerationResult>> {
    return this.http.post<ApiSuccess<BarcodeGenerationResult>>(
      `${environment.apiBaseUrl}/settings/barcode/variants/${variantId}/generate`,
      {},
      { headers: this.tenantHeaders }
    );
  }

  generateVariantBarcodes(payload: {
    variantIds?: string[];
    groupId?: string;
  }): Observable<ApiSuccess<BarcodeGenerationResult>> {
    if (payload.groupId) {
      return this.http.post<ApiSuccess<BarcodeGenerationResult>>(
        `${environment.apiBaseUrl}/settings/barcode/groups/${payload.groupId}/generate-missing`,
        {},
        { headers: this.tenantHeaders }
      );
    }

    return this.http.post<ApiSuccess<BarcodeGenerationResult>>(
      `${environment.apiBaseUrl}/settings/barcode/variants/generate-selected`,
      { variantIds: payload.variantIds || [] },
      { headers: this.tenantHeaders }
    );
  }

  regenerateVariantBarcode(variantId: string): Observable<ApiSuccess<BarcodeMutationResult>> {
    return this.http.post<ApiSuccess<BarcodeMutationResult>>(
      `${environment.apiBaseUrl}/settings/barcode/variants/${variantId}/regenerate`,
      { confirm: true },
      { headers: this.tenantHeaders }
    );
  }

  generateVariantSku(variantId: string): Observable<ApiSuccess<SkuGenerationResult>> {
    return this.http.post<ApiSuccess<SkuGenerationResult>>(
      `${environment.apiBaseUrl}/settings/sku/variants/${variantId}/generate`,
      {},
      { headers: this.tenantHeaders }
    );
  }

  generateVariantSkus(payload: {
    variantIds?: string[];
    groupId?: string;
  }): Observable<ApiSuccess<SkuGenerationResult>> {
    if (payload.groupId) {
      return this.http.post<ApiSuccess<SkuGenerationResult>>(
        `${environment.apiBaseUrl}/settings/sku/groups/${payload.groupId}/generate-missing`,
        {},
        { headers: this.tenantHeaders }
      );
    }
    return this.http.post<ApiSuccess<SkuGenerationResult>>(
      `${environment.apiBaseUrl}/settings/sku/variants/generate-selected`,
      { variantIds: payload.variantIds || [] },
      { headers: this.tenantHeaders }
    );
  }

  regenerateVariantSku(variantId: string): Observable<ApiSuccess<SkuMutationResult>> {
    return this.http.post<ApiSuccess<SkuMutationResult>>(
      `${environment.apiBaseUrl}/settings/sku/variants/${variantId}/regenerate`,
      { confirm: true },
      { headers: this.tenantHeaders }
    );
  }

  deleteVariant(id: string): Observable<ApiSuccess<{ id: string; unmappedFromCollections?: number }>> {
    return this.http.delete<ApiSuccess<{ id: string; unmappedFromCollections?: number }>>(`${this.variantsUrl}/${id}`, { headers: this.tenantHeaders });
  }

  getVariantOrderCount(variantId: string): Observable<ApiSuccess<{ orderCount: number }>> {
    return this.http.get<ApiSuccess<{ orderCount: number }>>(`${this.variantsUrl}/${variantId}/order-count`, { headers: this.tenantHeaders });
  }

  getVariantOrderStatusBreakdown(variantId: string): Observable<ApiSuccess<{ draftCount: number; confirmedCount: number; totalCount: number }>> {
    return this.http.get<ApiSuccess<{ draftCount: number; confirmedCount: number; totalCount: number }>>(`${this.variantsUrl}/${variantId}/order-status-breakdown`, { headers: this.tenantHeaders });
  }

  previewVariantPrice(payload: {
    groupId: string;
    quantity: number;
    unitId: string;
    fieldOverrides?: Record<string, number>;
  }): Observable<ApiSuccess<VariantPricePreview>> {
    return this.http.post<ApiSuccess<VariantPricePreview>>(`${this.variantsUrl}/preview-price`, payload, { headers: this.tenantHeaders });
  }

  previewTargetMargin(payload: {
    targetMarginPercent: number;
    variantId?: string;
    groupId?: string;
    quantity?: number;
    unitId?: string;
  }): Observable<ApiSuccess<TargetMarginPreview>> {
    return this.http.post<ApiSuccess<TargetMarginPreview>>(`${this.variantsUrl}/target-margin-preview`, payload, { headers: this.tenantHeaders });
  }

  manualPriceUpdate(payload: ManualPriceUpdatePayload): Observable<ApiSuccess<ManualPriceUpdateResult>> {
    return this.http.post<ApiSuccess<ManualPriceUpdateResult>>(`${this.variantsUrl}/manual-price-update`, payload, { headers: this.tenantHeaders });
  }

  listGroups(page?: number, limit?: number, status?: 'ACTIVE' | 'INACTIVE'): Observable<ApiPaginated<Group>> {
    const params = new URLSearchParams();
    if (page) params.set('page', String(page));
    if (limit) params.set('limit', String(limit));
    if (status) params.set('status', status);

    const query = params.toString();
    const url = query ? `${this.groupsUrl}?${query}` : this.groupsUrl;
    return this.http.get<ApiPaginated<Group>>(url, { headers: this.tenantHeaders });
  }

  previewVariantCombinations(payload: {
    groupId: string;
    measuredOptions?: Array<{ quantity: number; unitId: string; enabled?: boolean }>;
    disabledCombinationKeys?: string[];
  }): Observable<ApiSuccess<VariantCombinationPreview>> {
    return this.http.post<ApiSuccess<VariantCombinationPreview>>(`${this.groupsUrl}/variants/auto-generate/preview`, payload, { headers: this.tenantHeaders });
  }

  listUnits(): Observable<ApiPaginated<Unit>> {
    return this.http.get<ApiPaginated<Unit>>(`${this.unitsUrl}?status=ACTIVE`, { headers: this.tenantHeaders });
  }
}
