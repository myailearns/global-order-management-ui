import { CommonModule } from '@angular/common';
import { HttpClient } from '@angular/common/http';
import { Component, HostListener, OnDestroy, computed, inject, OnInit, signal } from '@angular/core';
import { toSignal } from '@angular/core/rxjs-interop';
import { FormsModule } from '@angular/forms';
import { NavigationEnd, Router, RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { Subscription, filter, firstValueFrom, interval, map, startWith } from 'rxjs';
import {
  FormControlsModule,
  GomAlertToastComponent,
  GomAlertToastService,
  GomButtonComponent,
  GomConfirmationModalComponent,
  GomInputComponent,
  GomModalComponent,
  GomTableBulkAction,
  GomTableBulkActionEvent,
  GomTableColumn,
  GomTableComponent,
  GomTableRow,
  GomTabsComponent,
  TabItem,
} from '@gomlibs/ui';
import { AuthSessionService } from '../../../core/auth/auth-session.service';
import { FeatureConfigValue } from '../../../core/auth/auth-session.model';
import { AppLanguage, I18nService } from '../../../core/i18n/i18n.service';
import { environment } from '../../../../environments/environment';
import { AdminNotification, AdminNotificationService } from './admin-notification.service';
import { HeaderSearchService } from './header-search.service';
import { NAV_ITEMS, NavItem } from './nav.config';
import { OrdersService } from '../../../features/order/orders/orders.service';
import { CreateOrderCatalogCacheService, CreateOrderCatalogScope } from '../../../features/order/new-care-order/create-order-catalog-cache.service';
import { OfflineModeService } from '../../../features/order/offline/offline-mode.service';
import {
  OfflineBulkResult,
  OfflineCatalogManagerService,
  OfflineCatalogOverview,
  OfflineChangeResult,
} from '../../../features/order/offline/offline-catalog-manager.service';
import { OfflineQueueItem, OfflineQueueService } from '../../../features/order/offline/offline-queue.service';
import { OfflineSyncResult, OfflineSyncService } from '../../../features/order/offline/offline-sync.service';
import { TenantAccessService } from '../../../features/saas-tenant-admin/services/tenant-access.service';
import { TenantAdminSummary } from '../../../features/saas-tenant-admin/models/tenant-access.model';

interface SubscriptionFeatureRow {
  featureKey: string;
  featureName: string;
  limitText: string;
}

interface SubscriptionFeatureModule {
  moduleKey: string;
  moduleLabel: string;
  rows: SubscriptionFeatureRow[];
}

type OfflineDataTab = 'categories' | 'products' | 'customers';

interface OfflineDeleteRequest {
  tab: OfflineDataTab;
  ids: string[];
}

const OFFLINE_TAB_LABELS: Record<OfflineDataTab, { singular: string; plural: string }> = {
  categories: { singular: 'category', plural: 'categories' },
  products: { singular: 'product', plural: 'products' },
  customers: { singular: 'customer', plural: 'customers' },
};

const formatOfflineDate = (value: unknown): string => {
  const date = new Date(String(value));
  return Number.isNaN(date.getTime()) ? '-' : date.toLocaleString();
};

const formatOfflinePrice = (value: number): string => `₹${Number(value || 0).toFixed(2).replace(/\.00$/, '')}`;

@Component({
  selector: 'gom-lib-shell',
  standalone: true,
  imports: [
    CommonModule,
    FormsModule,
    RouterLink,
    RouterLinkActive,
    RouterOutlet,
    TranslateModule,
    FormControlsModule,
    GomAlertToastComponent,
    GomButtonComponent,
    GomConfirmationModalComponent,
    GomInputComponent,
    GomModalComponent,
    GomTableComponent,
    GomTabsComponent,
  ],
  templateUrl: './gom-shell.component.html',
  styleUrl: './gom-shell.component.scss',
})
export class GomShellComponent implements OnInit, OnDestroy {
  private readonly i18n = inject(I18nService);
  private readonly router = inject(Router);
  private readonly authSession = inject(AuthSessionService);
  private readonly http = inject(HttpClient);
  private readonly adminNotifService = inject(AdminNotificationService);
  private readonly headerSearch = inject(HeaderSearchService);
  private readonly ordersService = inject(OrdersService);
  private readonly catalogCache = inject(CreateOrderCatalogCacheService);
  private readonly offlineMode = inject(OfflineModeService);
  private readonly offlineQueue = inject(OfflineQueueService);
  private readonly offlineSync = inject(OfflineSyncService);
  private readonly offlineCatalogManager = inject(OfflineCatalogManagerService);
  private readonly tenantAccessService = inject(TenantAccessService);
  private readonly toast = inject(GomAlertToastService);

  readonly menuOpen = signal(false);
  openOrderGlobalFilter(): void {
    this.headerSearch.requestFilter();
  }
  readonly desktopNavCollapsed = signal(false);
  readonly currentLanguage = signal<AppLanguage>(this.i18n.currentLanguage());
  readonly currentSession = this.authSession.session;
  readonly tenantApplicationName = signal('');
  readonly clearLocalCatalogConfirmOpen = signal(false);
  readonly clearingLocalCatalog = signal(false);
  readonly catalogSyncModalOpen = signal(false);
  readonly subscriptionDetailsModalOpen = signal(false);
  readonly subscriptionDetailsLoading = signal(false);
  readonly subscriptionDetailsError = signal<string | null>(null);
  readonly subscriptionSummary = signal<TenantAdminSummary | null>(null);
  readonly subscriptionFeatureModules = computed<SubscriptionFeatureModule[]>(() => {
    const summary = this.subscriptionSummary();
    if (!summary) {
      return [];
    }

    const permissionRows = Array.isArray(summary.availablePermissions) ? summary.availablePermissions : [];
    const uniqueByKey = new Map<string, { module: string; displayName: string }>();

    for (const permission of permissionRows) {
      const key = String(permission.key || '').trim().toLowerCase();
      if (!key || uniqueByKey.has(key)) {
        continue;
      }

      const displayName = String(permission.displayName || permission.action || key).trim() || key;
      const module = String(permission.module || 'general').trim().toLowerCase() || 'general';
      uniqueByKey.set(key, { module, displayName });
    }

    const grouped = new Map<string, SubscriptionFeatureRow[]>();
    for (const [key, value] of uniqueByKey.entries()) {
      const rows = grouped.get(value.module) || [];
      rows.push({
        featureKey: key,
        featureName: value.displayName,
        limitText: this.getFeatureLimitText(key, summary),
      });
      grouped.set(value.module, rows);
    }

    return [...grouped.entries()]
      .map(([moduleKey, rows]) => {
        const sortedRows = [...rows].sort((left, right) => left.featureName.localeCompare(right.featureName));
        return {
          moduleKey,
          moduleLabel: this.toTitleLabel(moduleKey),
          rows: sortedRows,
        };
      })
      .sort((left, right) => left.moduleLabel.localeCompare(right.moduleLabel));
  });
  readonly catalogStorageEnabled = this.catalogCache.activeEnabled;
  readonly catalogLastUpdated = this.catalogCache.activeLastUpdated;
  readonly catalogRefreshing = this.catalogCache.activeRefreshing;
  readonly catalogImageStats = this.catalogCache.activeImageStats;
  readonly isOffline = this.offlineMode.isOffline;
  readonly offlineSyncing = this.offlineSync.syncing;
  readonly offlineSyncProgress = this.offlineSync.progress;
  readonly offlineQueueSummary = this.offlineQueue.summary;
  readonly offlineSyncModalOpen = signal(false);
  readonly offlineQueueItems = signal<OfflineQueueItem[]>([]);
  readonly offlineQueueRows = computed<GomTableRow[]>(() => this.offlineQueueItems().map((item) => this.toOfflineQueueRow(item)));
  readonly offlineQueueColumns: GomTableColumn[] = [
    { key: 'typeLabel', header: 'Type', width: '120px' },
    { key: 'reference', header: 'Reference' },
    { key: 'customer', header: 'Customer' },
    { key: 'itemCount', header: 'Items', width: '80px', cellAlign: 'right', headerAlign: 'right' },
    {
      key: 'total',
      header: 'Total',
      width: '110px',
      cellAlign: 'right',
      headerAlign: 'right',
      format: (value) => (typeof value === 'number' ? `₹${value.toFixed(2)}` : '-'),
    },
    {
      key: 'createdAt',
      header: 'Created',
      width: '170px',
      format: (value) => new Date(String(value)).toLocaleString(),
    },
    {
      key: 'status',
      header: 'Status',
      width: '110px',
      chipTone: (value) => (value === 'Failed' ? 'danger' : 'pending'),
    },
    { key: 'lastError', header: 'Error', width: '260px', textMode: 'wrap' },
    {
      key: 'actions',
      header: 'Actions',
      width: '120px',
      actionButtons: [{
        actionKey: 'discard',
        label: () => 'Discard',
        icon: 'ri-delete-bin-line',
        variant: 'secondary',
        disabled: (row) => row['status'] !== 'Failed',
        disabledTooltip: 'Only items that failed to sync can be discarded.',
      }],
    },
  ];

  readonly offlineDataTab = signal<OfflineDataTab>('categories');
  readonly offlineOverview = signal<OfflineCatalogOverview | null>(null);
  readonly offlineOverviewLoading = signal(false);
  readonly offlineDataBusy = signal<'update' | 'delete' | 'download' | 'download-all' | 'update-all' | 'redownload' | null>(null);
  readonly offlineRedownloadConfirmOpen = signal(false);
  readonly offlineDeleteRequest = signal<OfflineDeleteRequest | null>(null);
  private readonly cartVariantIds = computed(() => new Set(this.catalogCache.activeCart().variantIds));
  readonly offlineDataTabs = computed<TabItem[]>(() => {
    const overview = this.offlineOverview();
    return [
      { id: 'categories', label: `Categories (${overview?.categories.length ?? 0})` },
      { id: 'products', label: `Products (${overview?.products.length ?? 0})` },
      { id: 'customers', label: `Customers (${overview?.customers.length ?? 0})` },
    ];
  });
  readonly offlineCategoryRows = computed<GomTableRow[]>(() => {
    const inCart = this.cartVariantIds();
    return (this.offlineOverview()?.categories ?? []).map((item) => {
      const locked = item.variantIds.some((id) => inCart.has(id));
      return {
        _id: item.id,
        name: item.name,
        productCount: item.productCount,
        updatedAt: item.updatedAt,
        status: locked ? 'In cart' : 'Downloaded',
        deleteLocked: locked,
        updateLocked: false,
        lockReason: 'Has products in the current cart. Remove them from the cart to delete.',
      };
    });
  });
  readonly offlineProductRows = computed<GomTableRow[]>(() => {
    const inCart = this.cartVariantIds();
    return (this.offlineOverview()?.products ?? []).map((item) => {
      const locked = item.variantIds.some((id) => inCart.has(id));
      return {
        _id: item.id,
        name: item.name,
        categories: item.categories,
        variantCount: item.variantCount,
        price: item.minPrice === item.maxPrice
          ? formatOfflinePrice(item.minPrice)
          : `${formatOfflinePrice(item.minPrice)} - ${formatOfflinePrice(item.maxPrice)}`,
        stock: item.stock === null ? '-' : String(Math.round(item.stock * 100) / 100),
        updatedAt: item.updatedAt,
        status: locked ? 'In cart' : 'Downloaded',
        deleteLocked: locked,
        updateLocked: false,
        lockReason: 'In the current cart. Remove it from the cart to delete.',
      };
    });
  });
  readonly offlineCustomerRows = computed<GomTableRow[]>(() => {
    const currentCustomerId = this.catalogCache.activeCart().customerId;
    return (this.offlineOverview()?.customers ?? []).map((item) => {
      const inOrder = !!currentCustomerId && item.id === currentCustomerId;
      return {
        _id: item.id,
        name: item.name,
        phone: item.phone,
        email: item.email || '-',
        updatedAt: item.updatedAt,
        status: item.pendingSync ? 'Waiting to sync' : inOrder ? 'In order' : 'Downloaded',
        deleteLocked: inOrder || item.pendingSync,
        updateLocked: item.pendingSync,
        lockReason: item.pendingSync
          ? 'Created offline and waiting to sync.'
          : 'Selected on the current order. Change the customer to delete.',
      };
    });
  });
  readonly offlineActiveRows = computed<GomTableRow[]>(() => {
    switch (this.offlineDataTab()) {
      case 'products':
        return this.offlineProductRows();
      case 'customers':
        return this.offlineCustomerRows();
      default:
        return this.offlineCategoryRows();
    }
  });
  readonly offlineActiveColumns = computed<GomTableColumn[]>(() => {
    switch (this.offlineDataTab()) {
      case 'products':
        return this.offlineProductColumns;
      case 'customers':
        return this.offlineCustomerColumns;
      default:
        return this.offlineCategoryColumns;
    }
  });
  readonly offlineSelectionLabel = computed(() => OFFLINE_TAB_LABELS[this.offlineDataTab()].singular);
  readonly offlineDownloadNewLabel = computed(() => (
    this.offlineDataBusy() === 'download' ? 'Downloading...' : `Download new ${OFFLINE_TAB_LABELS[this.offlineDataTab()].plural}`
  ));
  readonly offlineDeleteMessage = computed(() => {
    const request = this.offlineDeleteRequest();
    if (!request) {
      return '';
    }

    const labels = OFFLINE_TAB_LABELS[request.tab];
    const noun = request.ids.length === 1 ? labels.singular : labels.plural;
    const extra = request.tab === 'categories' ? ' Their products are removed from offline data as well.' : '';
    return `Remove ${request.ids.length} ${noun} from offline data?${extra} You can download them again later. Items already saved in offline orders are not affected.`;
  });
  readonly offlineBulkActions: GomTableBulkAction[] = [
    { actionKey: 'update', label: 'Update selected', icon: 'ri-refresh-line', variant: 'secondary' },
    { actionKey: 'delete', label: 'Delete selected', icon: 'ri-delete-bin-line', variant: 'danger' },
  ];
  private readonly offlineStatusColumn: GomTableColumn = {
    key: 'status',
    header: 'Status',
    width: '130px',
    chipTone: (value) => (value === 'Downloaded' ? 'success' : 'warning'),
  };
  private readonly offlineUpdatedColumn: GomTableColumn = {
    key: 'updatedAt',
    header: 'Last updated',
    width: '170px',
    format: formatOfflineDate,
  };
  private readonly offlineActionsColumn: GomTableColumn = {
    key: 'actions',
    header: 'Actions',
    width: '210px',
    actionButtons: [
      {
        actionKey: 'update',
        label: () => 'Update',
        icon: 'ri-refresh-line',
        variant: 'secondary',
        disabled: (row) => row['updateLocked'] === true,
        disabledTooltip: (row) => String(row['lockReason'] || ''),
      },
      {
        actionKey: 'delete',
        label: () => 'Delete',
        icon: 'ri-delete-bin-line',
        variant: 'danger',
        disabled: (row) => row['deleteLocked'] === true,
        disabledTooltip: (row) => String(row['lockReason'] || ''),
      },
    ],
  };
  private readonly offlineCategoryColumns: GomTableColumn[] = [
    { key: 'name', header: 'Category', sortable: true },
    { key: 'productCount', header: 'Products', width: '100px', cellAlign: 'right', headerAlign: 'right', sortable: true },
    this.offlineUpdatedColumn,
    this.offlineStatusColumn,
    this.offlineActionsColumn,
  ];
  private readonly offlineProductColumns: GomTableColumn[] = [
    { key: 'name', header: 'Product', sortable: true },
    { key: 'categories', header: 'Category' },
    { key: 'variantCount', header: 'Variants', width: '90px', cellAlign: 'right', headerAlign: 'right', sortable: true },
    { key: 'price', header: 'Price', width: '130px', cellAlign: 'right', headerAlign: 'right' },
    { key: 'stock', header: 'Stock', width: '90px', cellAlign: 'right', headerAlign: 'right' },
    this.offlineUpdatedColumn,
    this.offlineStatusColumn,
    this.offlineActionsColumn,
  ];
  private readonly offlineCustomerColumns: GomTableColumn[] = [
    { key: 'name', header: 'Customer', sortable: true },
    { key: 'phone', header: 'Phone', width: '140px' },
    { key: 'email', header: 'Email' },
    this.offlineUpdatedColumn,
    this.offlineStatusColumn,
    this.offlineActionsColumn,
  ];

  // Admin in-app notifications
  readonly notifPanelOpen = signal(false);
  readonly unreadNotifCount = signal(0);
  readonly notifications = signal<AdminNotification[]>([]);
  readonly notifLoading = signal(false);
  readonly profileMenuOpen = signal(false);
  private pollSub?: Subscription;
  /** -1 = baseline not yet set; avoids beeping on first load */
  private _lastKnownUnreadCount = -1;
  private audioCtx: AudioContext | null = null;
  private audioPrimed = false;
  private readonly primeAudioHandler = () => {
    void this.primeAudioContext();
  };
  private readonly currentUrl = toSignal(
    this.router.events.pipe(
      filter((event): event is NavigationEnd => event instanceof NavigationEnd),
      map(() => this.router.url),
      startWith(this.router.url),
    ),
    { initialValue: this.router.url },
  );
  readonly isAuthRoute = computed(() => {
    const path = this.currentUrl().split('?')[0];
    return path === '/platform-login'
      || path === '/tenant-login'
      || path.startsWith('/tenant-login/')
      || path === '/reset-password'
      || path === '/access-denied'
      || path.startsWith('/auth');
  });
  readonly showTopbarSearch = computed(() => this.headerSearch.activeContext() === 'orders-create');
  readonly isCreateOrderRoute = computed(() => {
    const url = this.currentUrl();
    return url.startsWith('/orders/create') || url.startsWith('/orders/new-care-order');
  });
  readonly languageOptions: Array<{ value: AppLanguage; labelKey: string }> = [
    { value: 'en', labelKey: 'app.language.english' },
    { value: 'hi', labelKey: 'app.language.hindi' },
    { value: 'te', labelKey: 'app.language.telugu' },
  ];
  readonly expandedSections = signal<Record<NavItem['section'], boolean>>({
    'Master Setup': true,
    'Marketplace': true,
    'Product Setup': true,
    'Order Management': true,
    'Customers': true,
    'Vendor Management': true,
    'Delivery Partners': true,
    'Reports': true,
    'Account Management': true,
    'Admin App': true,
    'Web App': true,
    'Settings': true,
    'Notifications': true,
  });

  readonly navItems: NavItem[] = NAV_ITEMS;

  private readonly standaloneNavOrder = ['/saas-admin/dashboard', '/saas-admin/offers'];
  private readonly standaloneNavRoutes = new Set<string>(this.standaloneNavOrder);

  readonly standaloneNavItems = computed(() => {
    const routeToItem = new Map(
      this.visibleNavItems()
        .filter((item) => this.standaloneNavRoutes.has(item.route))
        .map((item) => [item.route, item] as const),
    );

    return this.standaloneNavOrder
      .map((route) => routeToItem.get(route))
      .filter((item): item is NavItem => Boolean(item));
  });

  readonly groupedNavItems = computed(() =>
    this.visibleNavItems().filter((item) => !this.standaloneNavRoutes.has(item.route)),
  );

  readonly sections = computed<Array<NavItem['section']>>(() => {
    const visibleItems = this.groupedNavItems();
    const orderedSections: Array<NavItem['section']> = ['Master Setup', 'Marketplace', 'Product Setup', 'Order Management', 'Customers', 'Vendor Management', 'Delivery Partners', 'Reports', 'Account Management', 'Admin App', 'Web App', 'Settings', 'Notifications'];
    return orderedSections.filter((section) => visibleItems.some((item) => item.section === section));
  });

  readonly visibleNavItems = computed(() => {
    const session = this.currentSession();
    if (!session) {
      return [];
    }

    return this.navItems.filter((item) => {
      if (item.actor !== session.actorType) {
        return false;
      }

      if (item.capability && !session.capabilities.includes(item.capability)) {
        return false;
      }

      // For tenant actors: if nav item declares featureKeys, check ONLY the first feature (the .list permission).
      // This keeps nav visibility in sync with the route guard which enforces the first featureKey.
      // First featureKey should always be the .list permission (e.g., 'category.list', 'group.list', etc.)
      if (item.featureKeys?.length && session.actorType === 'tenant') {
        const listPermission = item.featureKeys[0]; // First featureKey is ALWAYS .list
        return this.authSession.hasFeature(listPermission);
      }

      return true;
    });
  });

  isNavExpanded(): boolean {
    return this.isDesktopViewport() ? !this.desktopNavCollapsed() : this.menuOpen();
  }

  toggleMenu(): void {
    this.menuOpen.update((open) => !open);
  }

  toggleNav(): void {
    if (this.isDesktopViewport()) {
      this.toggleDesktopNav();
      return;
    }

    this.toggleMenu();
  }

  @HostListener('window:keydown', ['$event'])
  onGlobalShortcut(event: KeyboardEvent): void {
    if (!event.altKey || event.ctrlKey || event.metaKey || String(event.key || '').toLowerCase() !== 'n') {
      return;
    }

    const session = this.currentSession();
    if (session?.actorType !== 'tenant' || !session.capabilities.includes('orders') || !this.authSession.hasFeature('order.create')) {
      return;
    }

    event.preventDefault();
    event.stopPropagation();
    this.closeMenu();
    if (!this.isCreateOrderRoute()) {
      void this.router.navigateByUrl('/orders/create');
    }
  }

  get topbarSearchValue(): string {
    return this.headerSearch.value();
  }

  onTopbarSearchChange(value: string): void {
    this.headerSearch.setValue(value);
  }

  ngOnInit(): void {
    this.loadTenantApplicationName();
    void this.offlineQueue.refreshSummary();

    this.router.events
      .pipe(filter((event): event is NavigationEnd => event instanceof NavigationEnd))
      .subscribe(() => {
        this.loadTenantApplicationName();
      });

    // Poll unread notification count every 30 seconds (tenant only)
    this.pollSub = interval(30_000)
      .pipe(startWith(0))
      .subscribe(() => this.refreshUnreadCount());

    // Prime browser audio permission on first interaction for reliable alert beeps.
    if (typeof window !== 'undefined') {
      window.addEventListener('pointerdown', this.primeAudioHandler, { once: true });
      window.addEventListener('keydown', this.primeAudioHandler, { once: true });
    }
  }

  ngOnDestroy(): void {
    this.pollSub?.unsubscribe();
    if (typeof window !== 'undefined') {
      window.removeEventListener('pointerdown', this.primeAudioHandler);
      window.removeEventListener('keydown', this.primeAudioHandler);
    }
    void this.audioCtx?.close();
    this.audioCtx = null;
  }

  private async primeAudioContext(): Promise<void> {
    try {
      const ctx = this.getOrCreateAudioContext();
      if (ctx.state === 'suspended') {
        await ctx.resume();
      }
      this.audioPrimed = true;
    } catch {
      // Ignore browser autoplay-policy failures and retry on next interaction.
    }
  }

  private getOrCreateAudioContext(): AudioContext {
    this.audioCtx ??= new AudioContext();
    return this.audioCtx;
  }

  refreshUnreadCount(): void {
    const session = this.authSession.session();
    if (session?.actorType !== 'tenant') return;
    this.adminNotifService.getUnreadCount().subscribe((res) => {
      const newCount = res.data?.count ?? 0;
      const isFirstLoad = this._lastKnownUnreadCount === -1;
      if (!isFirstLoad && newCount > this._lastKnownUnreadCount) {
        this.playNewOrderAlert();
      }
      this._lastKnownUnreadCount = newCount;
      this.unreadNotifCount.set(newCount);
    });
  }

  /**
   * Plays a short double-beep using the Web Audio API.
   * No audio file needed — tones are synthesised in-browser.
   */
  private playNewOrderAlert(): void {
    if (!this.audioPrimed) {
      return;
    }
    try {
      const ctx = this.getOrCreateAudioContext();
      if (ctx.state === 'suspended') {
        return;
      }
      const playTone = (startTime: number, freq: number, duration: number) => {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.type = 'sine';
        osc.frequency.setValueAtTime(freq, startTime);
        gain.gain.setValueAtTime(0.35, startTime);
        gain.gain.exponentialRampToValueAtTime(0.001, startTime + duration);
        osc.start(startTime);
        osc.stop(startTime + duration);
      };
      playTone(ctx.currentTime, 880, 0.18);         // first beep  (A5)
      playTone(ctx.currentTime + 0.22, 1046, 0.18); // second beep (C6)
    } catch {
      // Web Audio not available — fail silently
    }
  }

  toggleNotifPanel(): void {
    void this.primeAudioContext();
    this.profileMenuOpen.set(false);
    if (!this.notifPanelOpen()) {
      this.openNotifPanel();
    } else {
      this.notifPanelOpen.set(false);
    }
  }

  openNotifPanel(): void {
    this.notifPanelOpen.set(true);
    this.notifLoading.set(true);
    this.adminNotifService.listNotifications(1, 20).subscribe((res) => {
      this.notifications.set(res.data ?? []);
      this.notifLoading.set(false);
    });
  }

  closeNotifPanel(): void {
    this.notifPanelOpen.set(false);
  }

  toggleProfileMenu(): void {
    this.closeNotifPanel();
    this.profileMenuOpen.update((open) => !open);
  }

  closeProfileMenu(): void {
    this.profileMenuOpen.set(false);
  }

  markNotifRead(notif: AdminNotification): void {
    if (notif.readAt) return;
    this.adminNotifService.markAsRead(notif._id).subscribe(() => {
      this.notifications.update((list) =>
        list.map((n) => (n._id === notif._id ? { ...n, readAt: new Date().toISOString() } : n)),
      );
      this.unreadNotifCount.update((c) => Math.max(0, c - 1));
    });
    if (notif.route) {
      void this.router.navigateByUrl(notif.route);
      this.notifPanelOpen.set(false);
    }
  }

  markAllNotifsRead(): void {
    this.adminNotifService.markAllAsRead().subscribe(() => {
      this.notifications.update((list) =>
        list.map((n) => ({ ...n, readAt: n.readAt ?? new Date().toISOString() })),
      );
      this.unreadNotifCount.set(0);
    });
  }

  loadTenantApplicationName(): void {
    const session = this.authSession.session();
    if (session?.actorType !== 'tenant') {
      this.tenantApplicationName.set('');
      return;
    }

    this.ordersService.getTenantConfig().subscribe({
      next: (response) => {
        const displayName = String(response.data?.storefrontConfig?.storeDisplayName || '').trim();
        this.tenantApplicationName.set(displayName);
      },
      error: () => this.tenantApplicationName.set(''),
    });
  }

  closeMenu(): void {
    this.menuOpen.set(false);
  }

  toggleDesktopNav(): void {
    this.desktopNavCollapsed.update((collapsed) => !collapsed);
  }

  private isDesktopViewport(): boolean {
    if (typeof window === 'undefined') {
      return false;
    }

    return window.matchMedia('(min-width: 768px)').matches;
  }

  toggleSection(section: NavItem['section']): void {
    this.expandedSections.update((current) => ({
      ...current,
      [section]: !current[section],
    }));
  }

  isSectionExpanded(section: NavItem['section']): boolean {
    return this.expandedSections()[section];
  }

  navItemsBySection(section: NavItem['section']): NavItem[] {
    return this.groupedNavItems().filter((item) => item.section === section);
  }

  getSectionTranslationKey(section: NavItem['section']): string {
    if (section === 'Master Setup') {
      return 'app.navigation.masterSetup';
    }

    if (section === 'Marketplace') {
      return 'app.navigation.marketplace';
    }

    if (section === 'Product Setup') {
      return 'app.navigation.productSetup';
    }

    if (section === 'Customers') {
      return 'app.navigation.customerManagement';
    }

    if (section === 'Vendor Management') {
      return 'app.navigation.vendorManagement';
    }

    if (section === 'Delivery Partners') {
      return 'app.navigation.deliveryPartners';
    }

    if (section === 'Reports') {
      return 'app.navigation.reports';
    }

    if (section === 'Account Management') {
      return 'app.navigation.accountManagement';
    }

    if (section === 'Admin App') {
      return 'app.navigation.adminApp';
    }

    if (section === 'Web App') {
      return 'app.navigation.webApp';
    }

    if (section === 'Settings') {
      return 'app.navigation.settings';
    }

    if (section === 'Notifications') {
      return 'app.navigation.notifications';
    }

    return 'app.navigation.orderManagement';
  }

  changeLanguage(lang: string): void {
    if (lang !== 'en' && lang !== 'te' && lang !== 'hi') {
      return;
    }

    this.i18n.useLanguage(lang);
    this.currentLanguage.set(lang);
  }

  openProfileSettings(): void {
    this.closeProfileMenu();
    const route = this.currentSession()?.actorType === 'platform' ? '/settings/platform-users' : '/saas-admin/users';
    void this.router.navigateByUrl(route);
  }

  openSubscriptionDetailsModal(): void {
    this.closeProfileMenu();
    this.subscriptionDetailsModalOpen.set(true);
    this.loadSubscriptionDetails();
  }

  closeSubscriptionDetailsModal(): void {
    this.subscriptionDetailsModalOpen.set(false);
  }

  loadSubscriptionDetails(): void {
    const session = this.currentSession();
    if (session?.actorType !== 'tenant') {
      this.subscriptionSummary.set(null);
      this.subscriptionDetailsError.set('Subscription details are available for tenant accounts only.');
      return;
    }

    this.subscriptionDetailsLoading.set(true);
    this.subscriptionDetailsError.set(null);
    this.tenantAccessService.getTenantAdminSummary(session.tenantId).subscribe({
      next: (summary) => {
        this.subscriptionSummary.set(summary);
      },
      error: () => {
        this.subscriptionSummary.set(null);
        this.subscriptionDetailsError.set('Unable to load subscription details right now. Please try again shortly.');
        this.subscriptionDetailsLoading.set(false);
      },
      complete: () => {
        this.subscriptionDetailsLoading.set(false);
      },
    });
  }

  formatSubscriptionDate(value?: string | null): string {
    if (!value) {
      return 'N/A';
    }

    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
      return 'N/A';
    }

    return date.toLocaleDateString();
  }

  daysUntil(dateValue?: string | null): string {
    if (!dateValue) {
      return 'N/A';
    }

    const date = new Date(dateValue);
    if (Number.isNaN(date.getTime())) {
      return 'N/A';
    }

    const now = new Date();
    const msDiff = date.getTime() - now.getTime();
    const days = Math.ceil(msDiff / (1000 * 60 * 60 * 24));
    if (days < 0) {
      return 'Expired';
    }

    return `${days} day${days === 1 ? '' : 's'} left`;
  }

  formatLimit(max: number | null): string {
    if (max === null || max === undefined) {
      return 'Unlimited';
    }

    return String(max);
  }

  toUsagePercent(current: number, max: number | null): number {
    if (!max || max <= 0) {
      return 0;
    }

    return Math.max(0, Math.min(100, Math.round((current / max) * 100)));
  }

  private getFeatureLimitText(featureKey: string, summary: TenantAdminSummary): string {
    const session = this.currentSession();
    const configs = session?.effectiveFeatureConfigs?.[featureKey] || {};
    const entries = Object.entries(configs)
      .filter(([, value]) => value !== null && value !== undefined)
      .map(([configKey, value]) => `${this.toLimitLabel(configKey)}: ${this.toConfigValueLabel(value)}`);

    if (entries.length) {
      return entries.join(' | ');
    }

    if (featureKey.startsWith('users.') && summary.limits.maxUsers !== null) {
      return `Max users: ${summary.limits.maxUsers}`;
    }

    if (featureKey.startsWith('employees.') && summary.limits.maxEmployees !== null) {
      return `Max employees: ${summary.limits.maxEmployees}`;
    }

    if (featureKey.startsWith('roles.') && summary.limits.maxRoles !== null) {
      return `Max roles: ${summary.limits.maxRoles}`;
    }

    return 'Included in current plan';
  }

  private toTitleLabel(value: string): string {
    return String(value || '')
      .split(/[_\s.-]+/)
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ');
  }

  private toLimitLabel(value: string): string {
    const normalized = String(value || '').trim().toLowerCase();
    if (normalized === 'max_count') {
      return 'Max count';
    }

    if (normalized === 'max_images') {
      return 'Max images';
    }

    if (normalized === 'max_videos') {
      return 'Max videos';
    }

    return this.toTitleLabel(normalized);
  }

  private toConfigValueLabel(value: FeatureConfigValue): string {
    if (typeof value === 'boolean') {
      return value ? 'Yes' : 'No';
    }

    return String(value);
  }

  openClearLocalCatalogConfirmation(): void {
    this.clearLocalCatalogConfirmOpen.set(true);
  }

  openCatalogSyncModal(): void {
    this.offlineDataTab.set('categories');
    this.catalogSyncModalOpen.set(true);
    void this.loadOfflineOverview();
  }

  closeCatalogSyncModal(): void {
    if (!this.catalogRefreshing() && !this.offlineDataBusy()) {
      this.catalogSyncModalOpen.set(false);
      this.offlineDeleteRequest.set(null);
    }
  }

  setOfflineDataTab(tab: string | number): void {
    if (tab === 'categories' || tab === 'products' || tab === 'customers') {
      this.offlineDataTab.set(tab);
    }
  }

  onOfflineDataRowAction(event: { actionKey: string; row: GomTableRow }): void {
    this.handleOfflineDataAction(event.actionKey, [event.row]);
  }

  onOfflineDataBulkAction(event: GomTableBulkActionEvent): void {
    this.handleOfflineDataAction(event.actionKey, event.selectedRows);
  }

  async downloadAllNewOfflineData(): Promise<void> {
    await this.runBulkOfflineAction('download-all', (scope) => this.offlineCatalogManager.downloadAllNew(scope));
  }

  async updateAllOfflineData(): Promise<void> {
    await this.runBulkOfflineAction('update-all', (scope) => this.offlineCatalogManager.updateAllStored(scope));
  }

  requestRedownload(): void {
    if (!this.offlineDataBusy() && !this.catalogRefreshing()) {
      this.offlineRedownloadConfirmOpen.set(true);
    }
  }

  cancelRedownload(): void {
    this.offlineRedownloadConfirmOpen.set(false);
  }

  async confirmRedownload(): Promise<void> {
    this.offlineRedownloadConfirmOpen.set(false);
    this.offlineDataBusy.set('redownload');
    try {
      const downloaded = await this.catalogCache.refreshActiveCatalog();
      if (downloaded) {
        this.toast.success('All offline data was downloaded again.');
      } else {
        this.toast.warning('Offline data was not downloaded. Your previous data is kept.');
      }
    } finally {
      this.offlineDataBusy.set(null);
    }

    await this.loadOfflineOverview();
  }

  private async runBulkOfflineAction(
    action: 'download-all' | 'update-all',
    task: (scope: CreateOrderCatalogScope) => Promise<OfflineBulkResult>,
  ): Promise<void> {
    const scope = this.catalogCache.activeScope();
    if (!scope) {
      this.toast.warning('Offline data is not ready yet. Try again in a moment.');
      return;
    }
    if (this.offlineDataBusy() || this.catalogRefreshing()) {
      return;
    }

    this.offlineDataBusy.set(action);
    try {
      this.reportBulkOfflineResult(action, await task(scope));
    } catch {
      this.toast.error(action === 'download-all'
        ? 'Could not download new data. Check your connection and try again.'
        : 'Could not update offline data. Check your connection and try again.');
    } finally {
      this.offlineDataBusy.set(null);
    }

    await this.loadOfflineOverview();
  }

  private reportBulkOfflineResult(action: 'download-all' | 'update-all', result: OfflineBulkResult): void {
    const changed = result.categories + result.products + result.customers;
    const isDownload = action === 'download-all';
    if (changed === 0 && result.failed === 0) {
      this.toast.info(isDownload ? 'No new data found. Your offline data is up to date.' : 'Nothing to update.');
      return;
    }
    if (changed === 0) {
      this.toast.error(isDownload
        ? 'Could not download new data. Check your connection and try again.'
        : 'Could not update offline data. Check your connection and try again.');
      return;
    }

    const parts = [
      result.categories ? this.countLabel('categories', result.categories) : '',
      result.products ? this.countLabel('products', result.products) : '',
      result.customers ? this.countLabel('customers', result.customers) : '',
    ].filter(Boolean);
    const issues = [
      result.failed ? `${result.failed} could not be ${isDownload ? 'downloaded' : 'updated'}.` : '',
      result.imagesFailed ? `${result.imagesFailed} image(s) could not be downloaded.` : '',
    ].filter(Boolean);
    const message = `${isDownload ? 'Downloaded' : 'Updated'} ${parts.join(', ')}.${issues.length ? ` ${issues.join(' ')}` : ''}`;

    if (issues.length) {
      this.toast.warning(message);
      return;
    }

    this.toast.success(message);
  }

  async downloadNewOfflineData(): Promise<void> {
    const scope = this.catalogCache.activeScope();
    if (!scope) {
      this.toast.warning('Offline data is not ready yet. Try again in a moment.');
      return;
    }
    if (this.offlineDataBusy() || this.catalogRefreshing()) {
      return;
    }

    const tab = this.offlineDataTab();
    this.offlineDataBusy.set('download');
    try {
      const result = tab === 'categories'
        ? await this.offlineCatalogManager.downloadNewCategories(scope)
        : tab === 'products'
          ? await this.offlineCatalogManager.downloadNewProducts(scope)
          : await this.offlineCatalogManager.downloadNewCustomers(scope);
      this.reportOfflineDownloadNew(tab, result);
    } catch {
      this.toast.error(`Could not check for new ${OFFLINE_TAB_LABELS[tab].plural}. Check your connection and try again.`);
    } finally {
      this.offlineDataBusy.set(null);
    }

    await this.loadOfflineOverview();
  }

  private reportOfflineDownloadNew(tab: OfflineDataTab, result: OfflineChangeResult): void {
    const plural = OFFLINE_TAB_LABELS[tab].plural;
    if (result.changed === 0 && result.failed === 0) {
      this.toast.info(`No new ${plural} found. Your offline data is up to date.`);
      return;
    }
    if (result.changed === 0) {
      this.toast.error(`Could not download the new ${plural}. Check your connection and try again.`);
      return;
    }

    const parts = [`Downloaded ${this.countLabel(tab, result.changed)}.`];
    if (result.failed > 0) {
      parts.push(`${result.failed} could not be downloaded.`);
    }
    if (result.imagesFailed > 0) {
      parts.push(`${result.imagesFailed} image(s) could not be downloaded.`);
    }

    if (result.failed > 0 || result.imagesFailed > 0) {
      this.toast.warning(parts.join(' '));
      return;
    }

    this.toast.success(parts.join(' '));
  }

  cancelOfflineDelete(): void {
    if (!this.offlineDataBusy()) {
      this.offlineDeleteRequest.set(null);
    }
  }

  async confirmOfflineDelete(): Promise<void> {
    const request = this.offlineDeleteRequest();
    const scope = this.catalogCache.activeScope();
    if (!request || !scope) {
      this.offlineDeleteRequest.set(null);
      return;
    }

    this.offlineDataBusy.set('delete');
    try {
      const result = request.tab === 'categories'
        ? await this.offlineCatalogManager.deleteCategories(scope, request.ids)
        : request.tab === 'products'
          ? await this.offlineCatalogManager.deleteProducts(scope, request.ids)
          : await this.offlineCatalogManager.deleteCustomers(scope, request.ids);
      this.toast.success(`Removed ${this.countLabel(request.tab, result.changed)} from offline data.`);
    } catch {
      this.toast.error('Failed to remove the selected items from offline data.');
    } finally {
      this.offlineDataBusy.set(null);
      this.offlineDeleteRequest.set(null);
    }

    await this.loadOfflineOverview();
  }

  private handleOfflineDataAction(actionKey: string, rows: GomTableRow[]): void {
    if (this.offlineDataBusy() || this.catalogRefreshing()) {
      return;
    }

    const tab = this.offlineDataTab();
    if (actionKey === 'update') {
      const ids = rows.filter((row) => row['updateLocked'] !== true).map((row) => String(row['_id']));
      if (ids.length) {
        void this.updateOfflineData(tab, ids);
      }
      return;
    }

    if (actionKey === 'delete') {
      const eligible = rows.filter((row) => row['deleteLocked'] !== true);
      const skipped = rows.length - eligible.length;
      if (skipped > 0) {
        this.toast.warning(`${skipped} item(s) skipped because they are in the current cart or order.`);
      }
      if (eligible.length) {
        this.offlineDeleteRequest.set({ tab, ids: eligible.map((row) => String(row['_id'])) });
      }
    }
  }

  private async updateOfflineData(tab: OfflineDataTab, ids: string[]): Promise<void> {
    const scope = this.catalogCache.activeScope();
    if (!scope) {
      this.toast.warning('Offline data is not ready yet. Try again in a moment.');
      return;
    }

    this.offlineDataBusy.set('update');
    try {
      const result: OfflineChangeResult = tab === 'categories'
        ? await this.offlineCatalogManager.updateCategories(scope, ids)
        : tab === 'products'
          ? await this.offlineCatalogManager.updateProducts(scope, ids)
          : await this.offlineCatalogManager.updateCustomers(scope, ids);
      this.reportOfflineDataUpdate(tab, result);
    } catch {
      this.toast.error('Failed to update the selected items.');
    } finally {
      this.offlineDataBusy.set(null);
    }

    await this.loadOfflineOverview();
  }

  private reportOfflineDataUpdate(tab: OfflineDataTab, result: OfflineChangeResult): void {
    if (result.changed === 0) {
      this.toast.error('Could not update the selected items. Check your connection and try again.');
      return;
    }

    const parts = [`Updated ${this.countLabel(tab, result.changed)}.`];
    if (result.failed > 0) {
      parts.push(`${result.failed} could not be updated.`);
    }
    if (result.imagesFailed > 0) {
      parts.push(`${result.imagesFailed} image(s) could not be downloaded.`);
    }

    if (result.failed > 0 || result.imagesFailed > 0) {
      this.toast.warning(parts.join(' '));
      return;
    }

    this.toast.success(parts.join(' '));
  }

  private countLabel(tab: OfflineDataTab, count: number): string {
    const labels = OFFLINE_TAB_LABELS[tab];
    return `${count} ${count === 1 ? labels.singular : labels.plural}`;
  }

  private async loadOfflineOverview(): Promise<void> {
    const scope = this.catalogCache.activeScope();
    if (!scope) {
      this.offlineOverview.set(null);
      return;
    }

    this.offlineOverviewLoading.set(true);
    try {
      this.offlineOverview.set(await this.offlineCatalogManager.loadOverview(scope));
    } finally {
      this.offlineOverviewLoading.set(false);
    }
  }

  onOfflineToggleClick(): void {
    if (this.catalogRefreshing() || this.offlineSyncing()) {
      return;
    }

    if (this.isOffline()) {
      void this.openOfflineSyncModal();
      return;
    }

    this.openCatalogSyncModal();
  }

  async downloadAndGoOffline(): Promise<void> {
    this.catalogSyncModalOpen.set(false);
    const downloaded = await this.catalogCache.refreshActiveCatalog();
    if (!downloaded) {
      this.toast.warning('Offline data was not downloaded. You are still online.');
      return;
    }

    this.offlineMode.goOffline();
    this.toast.success('Offline data downloaded. You are now offline.');
  }

  goOfflineWithoutDownload(): void {
    this.catalogSyncModalOpen.set(false);
    this.offlineMode.goOffline();
    this.toast.success('You are now offline using the last downloaded data.');
  }

  async openOfflineSyncModal(): Promise<void> {
    await this.loadOfflineQueueItems();
    this.offlineSyncModalOpen.set(true);
  }

  closeOfflineSyncModal(): void {
    this.offlineSyncModalOpen.set(false);
  }

  goOnlineWithoutSync(): void {
    this.offlineSyncModalOpen.set(false);
    this.offlineMode.goOnline();
    this.toast.success(this.i18n.instant('offlineSync.onlineWithoutSync'));
  }

  async onOfflineQueueRowAction(event: { actionKey: string; row: GomTableRow }): Promise<void> {
    if (event.actionKey !== 'discard') {
      return;
    }

    const item = this.offlineQueueItems().find((row) => row.id === event.row['_id']);
    if (!item || item.status !== 'FAILED') {
      return;
    }

    await this.offlineQueue.remove(item.id);
    await this.loadOfflineQueueItems();
  }

  async syncOfflineData(): Promise<void> {
    this.offlineSyncModalOpen.set(false);
    const wasOffline = this.isOffline();
    this.offlineMode.goOnline();
    if (this.offlineQueueSummary().total === 0) {
      this.toast.success('You are back online.');
      return;
    }

    const result = await this.offlineSync.syncAll();
    if (result.stoppedOffline && wasOffline) {
      this.offlineMode.goOffline();
    }
    this.reportOfflineSyncResult(result);
  }

  private toOfflineQueueRow(item: OfflineQueueItem): GomTableRow {
    const row: GomTableRow = {
      _id: item.id,
      createdAt: item.createdAt,
      status: item.status === 'FAILED' ? 'Failed' : 'Pending',
      lastError: item.lastError || '',
    };

    switch (item.type) {
      case 'CUSTOMER':
        return {
          ...row,
          typeLabel: 'Customer',
          reference: '-',
          customer: `${item.payload.name} · ${item.payload.phone}`,
          itemCount: '-',
          total: null,
        };
      case 'HOLD':
      case 'ORDER': {
        const { customer, draft, localOrderNo, snapshot } = item.payload;
        return {
          ...row,
          typeLabel: item.type === 'ORDER' ? 'Order' : 'Hold',
          reference: localOrderNo,
          customer: customer.phone ? `${customer.name} · ${customer.phone}` : customer.name,
          itemCount: draft.items.length,
          total: snapshot.grandTotal,
        };
      }
      case 'HOLD_DELETE':
        return {
          ...row,
          typeLabel: 'Hold deletion',
          reference: item.payload.orderNo || item.payload.orderId,
          customer: '-',
          itemCount: '-',
          total: null,
        };
    }
  }

  private async loadOfflineQueueItems(): Promise<void> {
    this.offlineQueueItems.set(await this.offlineQueue.list());
  }

  private reportOfflineSyncResult(result: OfflineSyncResult): void {
    if (result.stoppedOffline) {
      this.toast.warning('No connection. Offline data is kept and will sync when you go online.');
      return;
    }

    const parts = [
      result.customers ? `${result.customers} customer(s)` : '',
      result.holds ? `${result.holds} hold(s)` : '',
      result.orders ? `${result.orders} order(s)` : '',
      result.holdDeletes ? `${result.holdDeletes} hold deletion(s)` : '',
    ].filter(Boolean);
    const synced = parts.length ? `Synced ${parts.join(', ')}.` : 'Nothing was synced.';

    if (result.failed > 0) {
      this.toast.warning(`${synced} ${result.failed} item(s) failed. Open the sync badge to review them.`, 'Sync finished with errors', 6000);
      return;
    }

    this.toast.success(synced, 'Offline data synced');
  }

  formatCatalogLastUpdated(): string {
    const value = this.catalogLastUpdated();
    if (!value) {
      return 'Catalog has not been synchronized yet.';
    }

    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? 'Last update time is unavailable.' : date.toLocaleString();
  }

  cancelClearLocalCatalog(): void {
    if (!this.clearingLocalCatalog()) {
      this.clearLocalCatalogConfirmOpen.set(false);
    }
  }

  formatCatalogImageStats(): string {
    const stats = this.catalogImageStats();
    if (!stats || stats.count === 0) {
      return 'None';
    }

    const megabytes = stats.bytes / (1024 * 1024);
    const size = megabytes >= 1 ? `${megabytes.toFixed(1)} MB` : `${Math.max(1, Math.round(stats.bytes / 1024))} KB`;
    return `${stats.count} (${size})`;
  }

  async confirmClearLocalCatalog(): Promise<void> {
    if (this.clearingLocalCatalog()) {
      return;
    }

    if (this.isOffline()) {
      this.clearLocalCatalogConfirmOpen.set(false);
      this.toast.warning('Go online before clearing local storage.');
      return;
    }

    this.clearingLocalCatalog.set(true);
    try {
      const response = await firstValueFrom(this.ordersService.getTenantConfig());
      const config = response.data;
      const tenantId = String(config?.tenantId || this.currentSession()?.tenantId || '').trim();
      const storeSlug = String(
        config?.storefrontConfig?.storeSlug
        || config?.tenantId
        || '',
      ).trim().toLowerCase();
      if (!tenantId || !storeSlug) {
        throw new Error('Tenant catalog context is unavailable.');
      }

      await this.catalogCache.clear({ tenantId, storeSlug });
      this.clearLocalCatalogConfirmOpen.set(false);
      this.toast.success('Local Create Order catalog cleared.');
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : 'Failed to clear the local catalog.';
      this.toast.error(message);
    } finally {
      this.clearingLocalCatalog.set(false);
    }
  }

  logout(): void {
    const redirectUrl = this.authSession.getLoginRouteForActor(this.currentSession()?.actorType ?? 'tenant');
    this.authSession.logout();
    this.closeMenu();
    this.closeProfileMenu();
    void this.router.navigateByUrl(redirectUrl, { replaceUrl: true });
  }
}
