import { HttpClient } from '@angular/common/http';
import { Injectable, inject } from '@angular/core';
import { Observable } from 'rxjs';

import { environment } from '../../../../environments/environment';
import type { ApiPaginated, ApiSuccess } from '../../product/stock/stock.service';

export type VendorStatus = 'ACTIVE' | 'INACTIVE';

export interface Vendor {
  _id: string;
  name: string;
  contactPerson?: string;
  phone: string;
  email?: string;
  address?: string;
  gstNumber?: string;
  notes?: string;
  status: VendorStatus;
  createdAt: string;
  updatedAt: string;
}

export interface VendorPayload {
  name: string;
  contactPerson?: string;
  phone: string;
  email?: string;
  address?: string;
  gstNumber?: string;
  notes?: string;
  status?: VendorStatus;
}

export interface VendorDeleteResult {
  vendor: Vendor;
  deleted?: boolean;
  deactivated?: boolean;
}

export interface VendorProductStock {
  groupId: string;
  groupName: string;
  variantId?: string | null;
  variantName?: string | null;
  onHand: number;
  reserved: number;
  available: number;
  unit?: {
    _id: string;
    name: string;
    symbol: string;
  } | null;
}

export interface VendorStockHistoryEntry {
  _id: string;
  groupId: string;
  groupName?: string | null;
  variantId?: string | null;
  variantName?: string | null;
  movementType: string;
  quantity: number;
  unitId?: {
    _id: string;
    name: string;
    symbol: string;
  } | null;
  notes?: string | null;
  createdAt: string;
}

@Injectable({
  providedIn: 'root',
})
export class VendorsService {
  private readonly http = inject(HttpClient);
  private readonly vendorsUrl = `${environment.apiBaseUrl}/vendors`;

  list(params?: {
    page?: number;
    limit?: number;
    status?: VendorStatus;
    search?: string;
    sortBy?: string;
    order?: 'asc' | 'desc';
  }): Observable<ApiPaginated<Vendor>> {
    const query = new URLSearchParams();
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    if (params?.status) query.set('status', params.status);
    if (params?.search) query.set('search', params.search);
    if (params?.sortBy) query.set('sortBy', params.sortBy);
    if (params?.order) query.set('order', params.order);

    const suffix = query.toString();
    return this.http.get<ApiPaginated<Vendor>>(`${this.vendorsUrl}${suffix ? `?${suffix}` : ''}`);
  }

  getById(id: string): Observable<ApiSuccess<Vendor>> {
    return this.http.get<ApiSuccess<Vendor>>(`${this.vendorsUrl}/${id}`);
  }

  create(payload: VendorPayload): Observable<ApiSuccess<Vendor>> {
    return this.http.post<ApiSuccess<Vendor>>(this.vendorsUrl, payload);
  }

  update(id: string, payload: VendorPayload): Observable<ApiSuccess<Vendor>> {
    return this.http.put<ApiSuccess<Vendor>>(`${this.vendorsUrl}/${id}`, payload);
  }

  updateStatus(id: string, status: VendorStatus): Observable<ApiSuccess<Vendor>> {
    return this.http.patch<ApiSuccess<Vendor>>(`${this.vendorsUrl}/${id}/status`, { status });
  }

  delete(id: string): Observable<ApiSuccess<VendorDeleteResult>> {
    return this.http.delete<ApiSuccess<VendorDeleteResult>>(`${this.vendorsUrl}/${id}`);
  }

  listProducts(id: string): Observable<ApiSuccess<VendorProductStock[]>> {
    return this.http.get<ApiSuccess<VendorProductStock[]>>(`${this.vendorsUrl}/${id}/products`);
  }

  listStockHistory(
    id: string,
    params?: { page?: number; limit?: number }
  ): Observable<ApiPaginated<VendorStockHistoryEntry>> {
    const query = new URLSearchParams();
    if (params?.page) query.set('page', String(params.page));
    if (params?.limit) query.set('limit', String(params.limit));
    const suffix = query.toString();

    return this.http.get<ApiPaginated<VendorStockHistoryEntry>>(
      `${this.vendorsUrl}/${id}/stock-history${suffix ? `?${suffix}` : ''}`
    );
  }
}
