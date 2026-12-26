import { CommonModule } from '@angular/common';
import { Component, DestroyRef, HostListener, computed, inject, OnInit, signal } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import { take } from 'rxjs';

import {
  FormControlsModule,
  GomAccordionComponent,
  GomAlertToastService,
  GomButtonComponent,
  GomConfirmationModalComponent,
  GomModalComponent,
  GomTableColumn,
  GomTableComponent,
  GomTableQuery,
  GomTableRow,
} from '@gomlibs/ui';
import { AuthSessionService } from '../../../core/auth/auth-session.service';
import { DisableIfNoFeatureDirective } from '../../../shared/directives/disable-if-no-feature.directive';
import { PageHeadingComponent } from '../../../shared/components/page-heading/page-heading.component';
import {
  Vendor,
  VendorPayload,
  VendorProductStock,
  VendorStatus,
  VendorStockHistoryEntry,
  VendorsService,
} from './vendors.service';

interface VendorRow extends GomTableRow {
  _id: string;
  name: string;
  contactPerson: string;
  phone: string;
  email: string;
  status: VendorStatus;
  updatedAt: string;
  actions: string;
}

interface VendorProductRow extends GomTableRow {
  groupId: string;
  product: string;
  variant: string;
  onHand: string;
  reserved: string;
  available: string;
}

interface VendorHistoryRow extends GomTableRow {
  _id: string;
  product: string;
  movementType: string;
  quantity: string;
  available: string;
  notes: string;
  createdAt: string;
}

@Component({
  selector: 'gom-vendors',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    TranslateModule,
    FormControlsModule,
    GomAccordionComponent,
    DisableIfNoFeatureDirective,
    GomButtonComponent,
    GomTableComponent,
    GomModalComponent,
    GomConfirmationModalComponent,
    PageHeadingComponent,
  ],
  templateUrl: './vendors.component.html',
  styleUrl: './vendors.component.scss',
})
export class VendorsComponent implements OnInit {
  private readonly vendorsService = inject(VendorsService);
  private readonly authSession = inject(AuthSessionService);
  private readonly toast = inject(GomAlertToastService);
  private readonly fb = inject(FormBuilder);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);

  readonly loading = signal(false);
  readonly detailLoading = signal(false);
  readonly productLoading = signal(false);
  readonly historyLoading = signal(false);
  readonly saving = signal(false);
  readonly actionSaving = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly vendors = signal<Vendor[]>([]);
  readonly totalVendors = signal(0);
  readonly pageIndex = signal(0);
  readonly pageSize = signal(50);
  readonly allVendorsLoaded = signal(false);
  readonly selectedStatus = signal<'ALL' | VendorStatus>('ALL');
  readonly formOpen = signal(false);
  readonly detailOpen = signal(false);
  readonly vendorInformationExpanded = signal(false);
  readonly actionConfirmOpen = signal(false);
  readonly editingId = signal<string | null>(null);
  readonly selectedVendor = signal<Vendor | null>(null);
  readonly vendorProducts = signal<VendorProductStock[]>([]);
  readonly vendorHistory = signal<VendorStockHistoryEntry[]>([]);
  readonly vendorHistoryTotal = signal(0);
  readonly vendorHistoryPageIndex = signal(0);
  readonly vendorHistoryPageSize = signal(25);
  readonly actionTarget = signal<{
    vendor: Vendor;
    action: 'activate' | 'deactivate' | 'delete';
  } | null>(null);
  readonly viewportWidth = signal(window.innerWidth);

  readonly canView = computed(() => this.authSession.hasFeature('vendor.view'));
  readonly canCreate = computed(() => this.authSession.hasFeature('vendor.create'));
  readonly canEdit = computed(() => this.authSession.hasFeature('vendor.edit'));
  readonly canDelete = computed(() => this.authSession.hasFeature('vendor.delete'));
  readonly createLimit = computed(() => this.authSession.getFeatureConfigNumber('vendor.create', 'max_count'));
  readonly createRemaining = computed(() => {
    const limit = this.createLimit();
    return limit === null ? null : Math.max(limit - this.totalVendors(), 0);
  });
  readonly serverSidePagination = computed(() => this.totalVendors() > 500 && !this.allVendorsLoaded());
  readonly tableDataMode = computed<'client' | 'server'>(() => this.serverSidePagination() ? 'server' : 'client');
  readonly isMobileHeader = computed(() => this.viewportWidth() <= 768);

  readonly form = this.fb.nonNullable.group({
    name: ['', [Validators.required, Validators.minLength(2), Validators.maxLength(120)]],
    contactPerson: ['', [Validators.maxLength(120)]],
    phone: ['', [Validators.required, Validators.pattern(/^[+0-9 ()-]{7,20}$/)]],
    email: ['', [Validators.email, Validators.maxLength(160)]],
    address: ['', [Validators.maxLength(500)]],
    gstNumber: ['', [Validators.maxLength(30)]],
    notes: ['', [Validators.maxLength(1000)]],
  });

  columns: GomTableColumn<VendorRow>[] = [
    { key: 'name', header: this.t('app.vendors.columns.vendor'), sortable: true, filterable: true, width: '14rem' },
    { key: 'contactPerson', header: this.t('app.vendors.columns.contactPerson'), sortable: true, width: '12rem' },
    { key: 'phone', header: this.t('app.vendors.columns.phone'), sortable: true, filterable: true, width: '10rem' },
    { key: 'email', header: this.t('app.vendors.columns.email'), sortable: true, width: '14rem' },
    { key: 'status', header: this.t('app.vendors.columns.status'), sortable: true, filterable: true, width: '9rem' },
    { key: 'updatedAt', header: this.t('app.vendors.columns.updated'), sortable: true, width: '10rem' },
    {
      key: 'actions',
      header: this.t('app.vendors.columns.actions'),
      width: '15rem',
      actionButtons: [
        {
          label: this.t('app.vendors.actions.view'),
          icon: 'ri-eye-line',
          actionKey: 'view',
          variant: 'secondary',
          disabled: () => !this.canView(),
        },
        {
          label: this.t('app.vendors.actions.edit'),
          icon: 'ri-edit-line',
          actionKey: 'edit',
          variant: 'secondary',
          disabled: () => !this.canEdit(),
        },
        {
          label: this.t('app.vendors.actions.more'),
          actionKey: 'more-actions',
          icon: 'ri-more-2-line',
          variant: 'secondary',
          subActions: [
            {
              label: this.t('app.vendors.actions.deactivate'),
              actionKey: 'deactivate',
              disabled: (row: VendorRow) => row.status !== 'ACTIVE' || !this.canEdit(),
            },
            {
              label: this.t('app.vendors.actions.activate'),
              actionKey: 'activate',
              disabled: (row: VendorRow) => row.status !== 'INACTIVE' || !this.canEdit(),
            },
            {
              label: this.t('app.vendors.actions.delete'),
              actionKey: 'delete',
              variant: 'danger',
              disabled: () => !this.canDelete(),
            },
          ],
        },
      ],
    },
  ];

  productColumns: GomTableColumn<VendorProductRow>[] = [
    { key: 'product', header: this.t('app.vendors.columns.product'), sortable: true, filterable: true },
    { key: 'variant', header: this.t('app.vendors.columns.variant'), sortable: true },
    { key: 'onHand', header: this.t('app.vendors.columns.onHand'), sortable: true, cellAlign: 'right' },
    { key: 'reserved', header: this.t('app.vendors.columns.reserved'), sortable: true, cellAlign: 'right' },
    { key: 'available', header: this.t('app.vendors.columns.available'), sortable: true, cellAlign: 'right' },
  ];

  historyColumns: GomTableColumn<VendorHistoryRow>[] = [
    { key: 'product', header: this.t('app.vendors.columns.product'), sortable: true, filterable: true },
    { key: 'movementType', header: this.t('app.vendors.columns.movementType'), sortable: true, filterable: true },
    { key: 'quantity', header: this.t('app.vendors.columns.quantity'), sortable: true },
    { key: 'available', header: this.t('app.vendors.columns.currentAvailable'), sortable: true },
    { key: 'notes', header: this.t('app.vendors.columns.notes'), width: '14rem' },
    { key: 'createdAt', header: this.t('app.vendors.columns.date'), sortable: true, width: '12rem' },
  ];

  readonly stats = computed(() => {
    const items = this.vendors();
    return {
      total: this.totalVendors(),
      active: items.filter((vendor) => vendor.status === 'ACTIVE').length,
      inactive: items.filter((vendor) => vendor.status === 'INACTIVE').length,
    };
  });

  readonly rows = computed<VendorRow[]>(() =>
    this.vendors().map((vendor) => ({
      _id: vendor._id,
      name: vendor.name,
      contactPerson: vendor.contactPerson || '-',
      phone: vendor.phone,
      email: vendor.email || '-',
      status: vendor.status,
      updatedAt: vendor.updatedAt ? new Date(vendor.updatedAt).toLocaleDateString() : '-',
      actions: '',
    }))
  );

  readonly productRows = computed<VendorProductRow[]>(() =>
    this.vendorProducts().map((item) => {
      const unit = item.unit?.symbol || '';
      return {
        groupId: `${item.groupId}:${item.variantId || ''}`,
        product: item.groupName,
        variant: item.variantName || '-',
        onHand: this.formatQuantity(item.onHand, unit),
        reserved: this.formatQuantity(item.reserved, unit),
        available: this.formatQuantity(item.available, unit),
      };
    })
  );

  readonly historyRows = computed<VendorHistoryRow[]>(() => {
    const availableByProduct = new Map(
      this.vendorProducts().map((item) => [
        `${item.groupId}:${item.variantId || ''}`,
        this.formatQuantity(item.available, item.unit?.symbol || ''),
      ])
    );

    return this.vendorHistory().map((entry) => ({
      _id: entry._id,
      product: entry.variantName
        ? `${entry.groupName || '-'} / ${entry.variantName}`
        : entry.groupName || '-',
      movementType: entry.movementType,
      quantity: this.formatQuantity(entry.quantity, entry.unitId?.symbol || ''),
      available:
        availableByProduct.get(`${entry.groupId}:${entry.variantId || ''}`)
        || availableByProduct.get(`${entry.groupId}:`)
        || '-',
      notes: entry.notes || '-',
      createdAt: entry.createdAt ? new Date(entry.createdAt).toLocaleString() : '-',
    }));
  });

  ngOnInit(): void {
    this.translate.get('app.vendors')
      .pipe(take(1), takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.refreshTranslations());
    this.translate.onLangChange
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.refreshTranslations());
    this.loadVendors();
  }

  @HostListener('window:resize')
  onWindowResize(): void {
    this.viewportWidth.set(window.innerWidth);
  }

  loadVendors(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    this.pageIndex.set(0);
    this.allVendorsLoaded.set(false);

    this.vendorsService.list({
      page: 1,
      limit: this.pageSize(),
      status: this.selectedStatus() === 'ALL' ? undefined : this.selectedStatus() as VendorStatus,
    }).subscribe({
      next: (response) => {
        this.totalVendors.set(response.pagination.total);
        this.vendors.set(response.data || []);
        this.allVendorsLoaded.set(response.pagination.total <= 500);
        this.loading.set(false);
      },
      error: (error) => {
        this.errorMessage.set(this.errorMessageFrom(error));
        this.loading.set(false);
      },
    });
  }

  applyStatusFilter(status: 'ALL' | VendorStatus): void {
    this.selectedStatus.set(this.selectedStatus() === status ? 'ALL' : status);
    this.loadVendors();
  }

  isStatusFilterActive(status: 'ALL' | VendorStatus): boolean {
    return this.selectedStatus() === status;
  }

  openCreate(): void {
    if (!this.canCreate()) {
      return;
    }
    const limit = this.createLimit();
    const remaining = this.createRemaining();
    if (limit !== null && remaining !== null && remaining <= 0) {
      this.toast.error(this.t('app.vendors.messages.limitReached', { limit }));
      return;
    }

    this.editingId.set(null);
    this.form.reset({
      name: '',
      contactPerson: '',
      phone: '',
      email: '',
      address: '',
      gstNumber: '',
      notes: '',
    });
    this.formOpen.set(true);
  }

  closeForm(): void {
    this.formOpen.set(false);
    this.editingId.set(null);
  }

  openEdit(vendor: Vendor): void {
    if (!this.canEdit()) {
      return;
    }
    this.editingId.set(vendor._id);
    this.form.reset({
      name: vendor.name,
      contactPerson: vendor.contactPerson || '',
      phone: vendor.phone,
      email: vendor.email || '',
      address: vendor.address || '',
      gstNumber: vendor.gstNumber || '',
      notes: vendor.notes || '',
    });
    this.formOpen.set(true);
  }

  saveVendor(): void {
    const id = this.editingId();
    if ((id && !this.canEdit()) || (!id && !this.canCreate())) {
      return;
    }
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      return;
    }

    const value = this.form.getRawValue();
    const payload: VendorPayload = {
      name: value.name.trim(),
      contactPerson: value.contactPerson.trim() || undefined,
      phone: value.phone.trim(),
      email: value.email.trim() || undefined,
      address: value.address.trim() || undefined,
      gstNumber: value.gstNumber.trim() || undefined,
      notes: value.notes.trim() || undefined,
    };

    this.saving.set(true);
    const request$ = id
      ? this.vendorsService.update(id, payload)
      : this.vendorsService.create(payload);

    request$.subscribe({
      next: () => {
        this.toast.success(this.t(id ? 'app.vendors.messages.updated' : 'app.vendors.messages.created'));
        this.closeForm();
        this.loadVendors();
        this.saving.set(false);
      },
      error: (error) => {
        this.toast.error(this.errorMessageFrom(error));
        this.saving.set(false);
      },
    });
  }

  onRowAction(event: { actionKey: string; row: GomTableRow }): void {
    const id = typeof event.row['_id'] === 'string' ? event.row['_id'] : '';
    const vendor = this.vendors().find((item) => item._id === id);
    if (!vendor) {
      return;
    }

    if (event.actionKey === 'view') {
      this.openDetails(vendor);
    } else if (event.actionKey === 'edit') {
      this.openEdit(vendor);
    } else if (event.actionKey === 'activate' || event.actionKey === 'deactivate' || event.actionKey === 'delete') {
      this.actionTarget.set({ vendor, action: event.actionKey });
      this.actionConfirmOpen.set(true);
    }
  }

  openDetails(vendor: Vendor): void {
    if (!this.canView()) {
      return;
    }
    this.detailOpen.set(true);
    this.vendorInformationExpanded.set(false);
    this.detailLoading.set(true);
    this.productLoading.set(true);
    this.historyLoading.set(true);
    this.selectedVendor.set(vendor);
    this.vendorProducts.set([]);
    this.vendorHistory.set([]);
    this.vendorHistoryTotal.set(0);
    this.vendorHistoryPageIndex.set(0);

    this.vendorsService.getById(vendor._id).subscribe({
      next: (response) => {
        this.selectedVendor.set(response.data);
        this.detailLoading.set(false);
      },
      error: (error) => {
        this.toast.error(this.errorMessageFrom(error));
        this.detailLoading.set(false);
      },
    });

    this.vendorsService.listProducts(vendor._id).subscribe({
      next: (response) => {
        this.vendorProducts.set(response.data || []);
        this.productLoading.set(false);
      },
      error: (error) => {
        this.toast.error(this.errorMessageFrom(error));
        this.productLoading.set(false);
      },
    });

    this.vendorsService.listStockHistory(
      vendor._id,
      {
        page: 1,
        limit: this.vendorHistoryPageSize(),
      }
    ).subscribe({
      next: (response) => {
        this.vendorHistory.set(response.data || []);
        this.vendorHistoryTotal.set(response.pagination.total);
        this.historyLoading.set(false);
      },
      error: (error) => {
        this.toast.error(this.errorMessageFrom(error));
        this.historyLoading.set(false);
      },
    });
  }

  closeDetails(): void {
    this.detailOpen.set(false);
    this.selectedVendor.set(null);
    this.vendorProducts.set([]);
    this.vendorHistory.set([]);
  }

  onHistoryQueryChange(query: GomTableQuery): void {
    const vendorId = this.selectedVendor()?._id;
    if (!vendorId) {
      return;
    }
    this.historyLoading.set(true);
    this.vendorsService.listStockHistory(vendorId, {
      page: query.pageIndex + 1,
      limit: query.pageSize,
    }).subscribe({
      next: (response) => {
        this.vendorHistory.set(response.data || []);
        this.vendorHistoryTotal.set(response.pagination.total);
        this.vendorHistoryPageIndex.set(query.pageIndex);
        this.vendorHistoryPageSize.set(query.pageSize);
        this.historyLoading.set(false);
      },
      error: (error) => {
        this.toast.error(this.errorMessageFrom(error));
        this.historyLoading.set(false);
      },
    });
  }

  closeActionConfirm(): void {
    this.actionConfirmOpen.set(false);
    this.actionTarget.set(null);
  }

  confirmAction(): void {
    const target = this.actionTarget();
    if (!target) {
      return;
    }
    if (target.action === 'delete' && !this.canDelete()) {
      return;
    }
    if (target.action !== 'delete' && !this.canEdit()) {
      return;
    }

    this.actionSaving.set(true);
    if (target.action === 'delete') {
      this.vendorsService.delete(target.vendor._id).subscribe({
        next: (response) => {
          const key = response.data.deactivated
            ? 'app.vendors.messages.deactivatedAfterDelete'
            : 'app.vendors.messages.deleted';
          this.toast.success(this.t(key, { name: target.vendor.name }));
          this.finishAction();
        },
        error: (error) => this.failAction(error),
      });
      return;
    }

    const nextStatus: VendorStatus = target.action === 'activate' ? 'ACTIVE' : 'INACTIVE';
    this.vendorsService.updateStatus(target.vendor._id, nextStatus).subscribe({
      next: () => {
        const key = target.action === 'activate'
          ? 'app.vendors.messages.activated'
          : 'app.vendors.messages.deactivated';
        this.toast.success(this.t(key, { name: target.vendor.name }));
        this.finishAction();
      },
      error: (error) => this.failAction(error),
    });
  }

  private finishAction(): void {
    this.actionSaving.set(false);
    this.closeActionConfirm();
    this.loadVendors();
  }

  private failAction(error: unknown): void {
    this.toast.error(this.errorMessageFrom(error));
    this.actionSaving.set(false);
  }

  actionTitle(): string {
    const action = this.actionTarget()?.action;
    return this.t(`app.vendors.confirm.${action || 'activate'}.title`);
  }

  actionMessage(): string {
    const target = this.actionTarget();
    return this.t(`app.vendors.confirm.${target?.action || 'activate'}.message`, {
      name: target?.vendor.name || '',
    });
  }

  actionButtonText(): string {
    const action = this.actionTarget()?.action;
    return this.t(`app.vendors.actions.${action || 'activate'}`);
  }

  actionVariant(): 'primary' | 'danger' {
    return this.actionTarget()?.action === 'activate' ? 'primary' : 'danger';
  }

  onTableQueryChange(query: GomTableQuery): void {
    if (!this.serverSidePagination()) {
      return;
    }
    this.loading.set(true);
    this.vendorsService.list({
      page: query.pageIndex + 1,
      limit: query.pageSize,
      status: this.selectedStatus() === 'ALL' ? undefined : this.selectedStatus() as VendorStatus,
      search: query.searchTerm?.trim() || undefined,
      sortBy: query.sort?.key || undefined,
      order: query.sort?.direction as 'asc' | 'desc' | undefined,
    }).subscribe({
      next: (response) => {
        this.vendors.set(response.data || []);
        this.totalVendors.set(response.pagination.total);
        this.pageIndex.set(query.pageIndex);
        this.pageSize.set(query.pageSize);
        this.loading.set(false);
      },
      error: (error) => {
        this.errorMessage.set(this.errorMessageFrom(error));
        this.loading.set(false);
      },
    });
  }

  loadAllVendors(): void {
    if (!this.totalVendors()) {
      return;
    }
    this.loading.set(true);
    this.vendorsService.list({
      page: 1,
      limit: this.totalVendors(),
      status: this.selectedStatus() === 'ALL' ? undefined : this.selectedStatus() as VendorStatus,
    }).subscribe({
      next: (response) => {
        this.vendors.set(response.data || []);
        this.totalVendors.set(response.pagination.total);
        this.allVendorsLoaded.set(true);
        this.pageIndex.set(0);
        this.loading.set(false);
      },
      error: (error) => {
        this.errorMessage.set(this.errorMessageFrom(error));
        this.loading.set(false);
      },
    });
  }

  isSaveDisabled(): boolean {
    const id = this.editingId();
    return this.saving() || this.form.invalid || (id ? !this.canEdit() : !this.canCreate());
  }

  private refreshTranslations(): void {
    this.columns = this.columns.map((column) => {
      const headerKeys: Record<string, string> = {
        name: 'vendor',
        contactPerson: 'contactPerson',
        phone: 'phone',
        email: 'email',
        status: 'status',
        updatedAt: 'updated',
        actions: 'actions',
      };
      return {
        ...column,
        header: this.t(`app.vendors.columns.${headerKeys[String(column.key)]}`),
        actionButtons: column.actionButtons?.map((button) => ({
          ...button,
          label: button.actionKey === 'view'
            ? this.t('app.vendors.actions.view')
            : button.actionKey === 'edit'
              ? this.t('app.vendors.actions.edit')
              : button.actionKey === 'more-actions'
                ? this.t('app.vendors.actions.more')
                : button.label,
        })),
      };
    });

    const translateColumns = <T extends GomTableRow>(
      columns: GomTableColumn<T>[],
      keyMap: Record<string, string>
    ): GomTableColumn<T>[] => columns.map((column) => ({
      ...column,
      header: this.t(`app.vendors.columns.${keyMap[String(column.key)]}`),
    }));

    this.productColumns = translateColumns(this.productColumns, {
      product: 'product',
      variant: 'variant',
      onHand: 'onHand',
      reserved: 'reserved',
      available: 'available',
    });
    this.historyColumns = translateColumns(this.historyColumns, {
      product: 'product',
      movementType: 'movementType',
      quantity: 'quantity',
      available: 'currentAvailable',
      notes: 'notes',
      createdAt: 'date',
    });
  }

  private formatQuantity(value: number, unit: string): string {
    return `${Number(value || 0).toLocaleString()}${unit ? ` ${unit}` : ''}`;
  }

  private t(key: string, params?: Record<string, unknown>): string {
    return this.translate.instant(key, params);
  }

  private errorMessageFrom(error: unknown): string {
    const message = (error as { error?: { message?: string } })?.error?.message;
    return typeof message === 'string' && message.trim()
      ? message
      : this.t('app.vendors.messages.loadFailed');
  }
}
