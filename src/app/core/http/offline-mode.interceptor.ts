import { HttpContextToken, HttpErrorResponse, HttpInterceptorFn } from '@angular/common/http';
import { inject } from '@angular/core';
import { Router } from '@angular/router';
import { throwError } from 'rxjs';

import { environment } from '../../../environments/environment';
import { OfflineModeService } from '../../features/order/offline/offline-mode.service';

export const ALLOW_OFFLINE_MODE_REQUEST = new HttpContextToken<boolean>(() => false);

const CREATE_ORDER_ROUTE_PREFIXES = ['/orders/create', '/orders/new-care-order'] as const;
const EXEMPT_API_PREFIXES = [
  '/auth',
  '/notifications',
  '/admin-notifications',
  '/tenant-access',
  '/tenant-account',
] as const;

export const offlineModeInterceptor: HttpInterceptorFn = (request, next) => {
  const baseUrl = String(environment.apiBaseUrl || '').trim();
  if (!baseUrl || !request.url.startsWith(baseUrl) || request.context.get(ALLOW_OFFLINE_MODE_REQUEST)) {
    return next(request);
  }

  if (!inject(OfflineModeService).isOffline()) {
    return next(request);
  }

  const router = inject(Router);
  if (!CREATE_ORDER_ROUTE_PREFIXES.some((prefix) => router.url.startsWith(prefix))) {
    return next(request);
  }

  const path = request.url.slice(baseUrl.length);
  if (EXEMPT_API_PREFIXES.some((prefix) => path.startsWith(prefix))) {
    return next(request);
  }

  return throwError(() => new HttpErrorResponse({
    url: request.url,
    status: 0,
    statusText: 'Offline mode',
    error: { message: 'You are in offline mode.' },
  }));
};
