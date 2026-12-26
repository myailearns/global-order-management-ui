import { CommonModule } from '@angular/common';
import { Component, HostListener, computed, inject, OnInit, signal } from '@angular/core';
import { FormBuilder, FormControl, FormRecord, ReactiveFormsModule, Validators } from '@angular/forms';
import { ActivatedRoute } from '@angular/router';
import { TranslateModule } from '@ngx-translate/core';
import { concatMap, forkJoin, from, Observable, of, switchMap, toArray } from 'rxjs';

import {
  FormControlsModule,
  GomAlertToastService,
  GomButtonComponent,
  GomButtonContentMode,
  GomConfirmationModalComponent,
  GomModalComponent,
  GomSelectOption,
  GomTableColumn,
  GomTableComponent,
  GomTableQuery,
  GomTableRow,
  getButtonContentMode,
  showButtonIcon,
  showButtonText,
  MenuComponent,
  MenuList,
} from '@gomlibs/ui';
import { AuthSessionService } from '../../../core/auth/auth-session.service';
import {
  AdjustStockPayload,
  Group,
  StockHistoryEntry,
  StockService,
  StockSummary,
  StockVariantItem,
  Unit,
  VariantStockInfo,
} from './stock.service';
import { LocalDateTimePipe } from '../../../shared/pipes/local-date-time.pipe';
import { DisableIfNoFeatureDirective } from '../../../shared/directives/disable-if-no-feature.directive';
import { PageHeadingComponent } from '../../../shared/components/page-heading/page-heading.component';
import { Vendor, VendorsService } from '../../vendor/vendors/vendors.service';

interface StockHistoryRow extends GomTableRow {
  _id: string;
  movementType: string;
  vendor: string;
  quantity: string;
  createdAt: string;
  rawEntry: StockHistoryEntry;
  actions: string;
}

interface VariantBreakdownRow extends GomTableRow {
  variantName: string;
  unit: string;
  onHand: number;
  reserved: number;
  available: number;
}

type PricingRecordForm = FormRecord<FormControl<number | null>>;

@Component({
  selector: 'gom-stock',
  standalone: true,
  imports: [
    CommonModule,
    ReactiveFormsModule,
    TranslateModule,
    FormControlsModule,
    DisableIfNoFeatureDirective,
    GomButtonComponent,
    GomTableComponent,
    GomModalComponent,
    GomConfirmationModalComponent,
    MenuComponent,
    PageHeadingComponent,
  ],
  templateUrl: './stock.component.html',
  styleUrl: './stock.component.scss',
})
export class StockComponent implements OnInit {
  private readonly stockService = inject(StockService);
  private readonly fb = inject(FormBuilder);
  private readonly toast = inject(GomAlertToastService);
  private readonly route = inject(ActivatedRoute);
  private readonly authSession = inject(AuthSessionService);
  private readonly vendorsService = inject(VendorsService);
  readonly localDateTimePipe = new LocalDateTimePipe();

  readonly loading = signal(false);
  readonly canCreateStock = computed(() => this.authSession.hasFeature('stock.create'));
  readonly canUpdateStock = computed(() => this.authSession.hasFeature('stock.edit') || this.authSession.hasFeature('stock.update'));
  readonly canDeleteStock = computed(() => this.authSession.hasFeature('stock.delete'));
  readonly vendorManagementEnabled = computed(() => this.authSession.hasFeature('vendor.list'));
  readonly stockCreateLimit = computed(() => this.authSession.getFeatureConfigNumber('stock.create', 'max_count'));
  readonly stockCreateUsed = signal(0);
  readonly stockCreateRemaining = computed(() => {
    const limit = this.stockCreateLimit();
    if (limit === null) {
      return null;
    }

    return Math.max(limit - this.stockCreateUsed(), 0);
  });
  readonly saving = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly viewportWidth = signal<number>(window.innerWidth);

  readonly groups = signal<Group[]>([]);
  readonly units = signal<Unit[]>([]);
  readonly vendors = signal<Vendor[]>([]);
  readonly selectedGroupId = signal<string>('');
  readonly summary = signal<StockSummary | null>(null);
  readonly history = signal<StockHistoryEntry[]>([]);
  readonly historyTotal = signal(0);
  readonly historyTablePageIndex = signal(0);
  readonly historyTablePageSize = signal(50);
  readonly canLoadAllHistory = signal(false);
  readonly allHistoryLoaded = signal(false);
  readonly serverSidePaginationHistory = computed(() => this.historyTotal() > 500);
  readonly historyTableDataMode = computed<'client' | 'server'>(() => (this.serverSidePaginationHistory() && !this.allHistoryLoaded() ? 'server' : 'client'));
  readonly currentGroupPricingFields = signal<Array<{ fieldId: string; key: string; type: 'NUMBER' | 'PERCENTAGE'; value: number }>>([]);
  readonly pricingForm = this.fb.record<FormControl<number | null>>({});
  readonly bulkVariantPricingForm = this.fb.record<FormControl<number | null>>({});
  readonly variantPricingForms = signal<Record<string, PricingRecordForm>>({});
  readonly bulkPricingApplyMode = signal<'EMPTY_ONLY' | 'OVERWRITE_ALL'>('EMPTY_ONLY');
  readonly variantPricingMode = signal<'NONE' | 'BULK' | 'CUSTOM'>('NONE');

  readonly groupVariants = signal<StockVariantItem[]>([]);
  readonly variantAvailableMap = signal<Record<string, number>>({});
  readonly variantAllocationQtys = signal<Record<string, number>>({});
  readonly variantStockInfo = signal<VariantStockInfo[]>([]);

  readonly selectedGroupType = computed<'MEASURED' | 'ATTRIBUTE' | 'HYBRID'>(() => {
    const selectedGroup = this.groups().find((g) => g._id === this.selectedGroupId());
    const value = String(selectedGroup?.groupType || 'MEASURED').toUpperCase();
    if (value === 'ATTRIBUTE' || value === 'HYBRID') {
      return value;
    }
    return 'MEASURED';
  });

  readonly isVariantTrackedGroup = computed<boolean>(() => {
    const groupType = this.selectedGroupType();
    return groupType === 'ATTRIBUTE' || groupType === 'HYBRID';
  });

  readonly isHybridGroup = computed<boolean>(() => this.selectedGroupType() === 'HYBRID');
  readonly showsVariantBreakdown = computed<boolean>(() => this.selectedGroupType() !== 'MEASURED');
  readonly selectedGroupName = computed<string>(() => this.groups().find((g) => g._id === this.selectedGroupId())?.name || '');
  readonly isMobileHeader = computed<boolean>(() => this.viewportWidth() <= 768);

  readonly allocationBaseTotal = computed<number>(() => {
    const qtys = this.variantAllocationQtys();
    return this.groupVariants().reduce((sum, v) => {
      const qty = Number(qtys[v._id] || 0);
      const factor = Number(v.convertedQuantity || 1);
      const base = Math.round(qty * factor * 10000) / 10000;
      return Math.round((sum + base) * 10000) / 10000;
    }, 0);
  });

  readonly allocationValidationError = computed<string | null>(() => {
    if (!this.isVariantTrackedGroup()) return null;
    if (this.allocationBaseTotal() <= 0) return 'Allocate quantity to at least one variant.';
    return null;
  });

  readonly addStockOpen = signal(false);
  readonly correctionOpen = signal(false);
  readonly editStockOpen = signal(false);
  readonly deleteStockConfirmOpen = signal(false);
  readonly selectedHistoryEntryId = signal<string | null>(null);
  readonly stockDetailsOpen = signal(false);
  readonly selectedStockDetailsEntry = signal<StockHistoryEntry | null>(null);
  readonly submitMode: GomButtonContentMode = getButtonContentMode('primary-action');
  readonly cancelMode: GomButtonContentMode = getButtonContentMode('dismiss');
  readonly headerMenuList: MenuList = {
    mainMenu: [
      {
        title: 'Save Alert Threshold',
        icon: 'ri-alarm-warning-line',
        clickEvent: () => this.saveReorderLevel(),
      },
      {
        title: 'Stock Correction',
        icon: 'ri-tools-line',
        clickEvent: () => this.openCorrection(),
      },
    ],
    portalMenu: [],
  };
  private requestedGroupId = '';
  private shouldAutoOpenAddStock = false;

  readonly filtersForm = this.fb.group({
    groupId: ['', [Validators.required]],
  });

  readonly reorderForm = this.fb.group({
    reorderLevel: [0, [Validators.required, Validators.min(0)]],
  });

  readonly costingForm = this.fb.group({
    costingMethod: ['WAC' as 'WAC' | 'LATEST' | 'FIFO', [Validators.required]],
  });

  readonly costingMethodOptions: GomSelectOption[] = [
    { value: 'WAC', label: 'Weighted Average Cost (Default)' },
    { value: 'LATEST', label: 'Latest Cost' },
  ];

  readonly addStockForm = this.fb.group({
    vendorId: [''],
    baseQuantity: [null as number | null, [Validators.min(0)]],
    baseUnit: [{ value: '', disabled: true }],
    subQuantity: [null as number | null, [Validators.min(0)]],
    subUnit: [''],
    notes: [''],
  });

  readonly subUnitOptions = computed<GomSelectOption[]>(() => {
    const baseId = this.baseUnitId();
    const allOptions = this.filteredUnitOptions();
    // Exclude the base unit from subunit dropdown
    return allOptions.filter((opt) => opt.value !== baseId);
  });

  readonly editStockForm = this.fb.group({
    vendorId: [''],
    quantity: [null as number | null, [Validators.required]],
    unitId: ['', [Validators.required]],
    notes: [''],
  });

  readonly correctionForm = this.fb.group({
    quantityDelta: [null as number | null, [Validators.required, Validators.min(0.000001)]],
    unitId: ['', [Validators.required]],
    variantId: [''],
    correctionReason: ['DAMAGE' as 'DAMAGE' | 'RETURN' | 'EXPIRY' | 'OTHER', [Validators.required]],
    notes: [''],
  });

  readonly correctionReasonOptions: GomSelectOption[] = [
    { value: 'DAMAGE', label: 'Damage' },
    { value: 'RETURN', label: 'Return' },
    { value: 'EXPIRY', label: 'Expiry' },
    { value: 'OTHER', label: 'Other' },
  ];

  readonly correctionVariantOptions = computed<GomSelectOption[]>(() =>
    this.groupVariants().map((v) => ({ value: v._id, label: v.name }))
  );

  readonly activeVendorOptions = computed<GomSelectOption[]>(() =>
    this.vendors()
      .filter((vendor) => vendor.status === 'ACTIVE')
      .map((vendor) => ({ value: vendor._id, label: vendor.name }))
  );

  readonly editVendorOptions = computed<GomSelectOption[]>(() => {
    const options = [...this.activeVendorOptions()];
    const currentVendor = this.history()
      .find((entry) => entry._id === this.selectedHistoryEntryId())
      ?.vendor;
    if (currentVendor && !options.some((option) => option.value === currentVendor._id)) {
      options.push({
        value: currentVendor._id,
        label: `${currentVendor.name} (${currentVendor.status === 'INACTIVE' ? 'Inactive' : 'Active'})`,
      });
    }
    return options;
  });

  readonly columns = computed<GomTableColumn<StockHistoryRow>[]>(() => [
    { key: 'movementType', header: 'Type', sortable: true, filterable: true, width: '8rem' },
    ...(this.vendorManagementEnabled()
      ? [{ key: 'vendor', header: 'Vendor', sortable: true, filterable: true, width: '12rem' } as GomTableColumn<StockHistoryRow>]
      : []),
    { key: 'quantity', header: 'Quantity', sortable: true, width: '12rem' },
    {
      key: 'createdAt',
      header: 'Date',
      sortable: true,
      width: '12rem',
    },
    {
      key: 'actions',
      header: 'Actions',
      width: '6rem',
      actionButtons: [
        {
          label: () => 'View details',
          actionKey: 'view-details',
          variant: 'secondary',
          icon: () => 'ri-eye-line',
        },
        {
          label: () => 'Edit',
          actionKey: 'edit',
          variant: 'secondary',
          icon: () => 'ri-edit-line',
          disabled: () => !this.canUpdateStock(),
        },
      ],
    },
  ]);

  readonly variantBreakdownRows = computed<GomTableRow[]>(() =>
    this.variantStockInfo().map((item) => ({
      variantName: item.variantName,
      vendor: item.vendor?.name || '–',
      unit: item.unit?.symbol || '–',
      onHand: Number(item.onHand || 0),
      reserved: Number(item.reserved || 0),
      available: Number(item.available || 0),
    }))
  );

  readonly variantBreakdownColumns = computed<GomTableColumn<GomTableRow>[]>(() => [
    { key: 'variantName', header: 'Variant', width: '18rem', sortable: true },
    ...(this.vendorManagementEnabled()
      ? [{ key: 'vendor', header: 'Vendor', width: '14rem', sortable: true, filterable: true } as GomTableColumn<GomTableRow>]
      : []),
    {
      key: 'unit',
      header: 'Unit',
      width: '8rem',
      cellAlign: 'center',
    },
    {
      key: 'onHand',
      header: 'On Hand',
      width: '10rem',
      cellAlign: 'right',
      format: (value) => String(Number(value || 0)),
    },
    {
      key: 'reserved',
      header: 'Reserved',
      width: '10rem',
      cellAlign: 'right',
      format: (value) => String(Number(value || 0)),
    },
    {
      key: 'available',
      header: 'Available',
      width: '10rem',
      cellAlign: 'right',
      format: (value) => String(Number(value || 0)),
      cellClass: (_, row) => Number((row as Record<string, unknown>)['available'] || 0) > 0 ? 'stock-breakdown__available--positive' : 'stock-breakdown__available--negative',
    },
  ]);

  readonly groupOptions = computed<GomSelectOption[]>(() =>
    this.groups().map((item) => ({
      value: item._id,
      label: item.name,
    }))
  );

  readonly baseUnitId = computed<string>(() => {
    const selectedGroup = this.groups().find((item) => item._id === this.selectedGroupId());
    return selectedGroup?.baseUnitId || '';
  });

  readonly filteredUnitOptions = computed<GomSelectOption[]>(() => {
    const selectedGroup = this.groups().find((item) => item._id === this.selectedGroupId());
    if (!selectedGroup) {
      return [];
    }

    const allowed = new Set([selectedGroup.baseUnitId, ...selectedGroup.allowedUnitIds].filter(Boolean));

    return this.units()
      .filter((unit) => allowed.has(unit._id))
      .map((unit) => {
        const isBase = unit._id === selectedGroup.baseUnitId;
        return { value: unit._id, label: `${unit.name} (${unit.symbol})${isBase ? ' [Base]' : ''}` };
      });
  });

  readonly rows = computed<StockHistoryRow[]>(() =>
    this.history().map((item, index, list) => {
      return {
        _id: item._id,
        movementType: item.movementType,
        vendor: item.vendor?.name || '-',
        quantity: this.formatHistoryQuantity(item),
        createdAt: this.localDateTimePipe.transform(item.createdAt),
        rawEntry: item,
        actions: 'Actions',
      };
    })
  );

  ngOnInit(): void {
    this.requestedGroupId = this.route.snapshot.queryParamMap.get('groupId') || '';
    this.shouldAutoOpenAddStock = this.route.snapshot.queryParamMap.get('openAdd') === '1';
    this.syncViewportWidth();
    this.loadInitialData();
  }

  private syncViewportWidth(): void {
    this.viewportWidth.set(window.innerWidth);
  }

  @HostListener('window:resize')
  onWindowResize(): void {
    this.syncViewportWidth();
  }

  loadInitialData(): void {
    this.loading.set(true);
    this.errorMessage.set(null);

    forkJoin({
      groups: this.stockService.listGroups(),
      units: this.stockService.listUnits(),
      vendors: this.authSession.hasFeature('vendor.list')
        ? this.vendorsService.list({ page: 1, limit: 5000, status: 'ACTIVE' })
        : of({
            success: true,
            data: [] as Vendor[],
            pagination: {
              page: 1,
              limit: 5000,
              total: 0,
              hasMore: false,
              totalPages: 0,
              canLoadAll: true,
            },
          }),
    }).subscribe({
      next: ({ groups, units, vendors }) => {
        const activeGroups = (groups.data || []).filter((item) => item.status === 'ACTIVE');
        const activeUnits = (units.data || []).filter((item) => item.status === 'ACTIVE');

        this.groups.set(activeGroups);
        this.units.set(activeUnits);
        this.vendors.set(vendors.data || []);

        const selectedGroupId =
          activeGroups.find((item) => item._id === this.requestedGroupId)?._id
          || activeGroups[0]?._id
          || '';
        this.filtersForm.patchValue({ groupId: selectedGroupId });

        if (selectedGroupId) {
          this.onGroupSelectionChange(selectedGroupId);

          if (this.shouldAutoOpenAddStock) {
            this.shouldAutoOpenAddStock = false;
            this.openAddStock();
          }
        }

        this.loading.set(false);
      },
      error: () => {
        this.errorMessage.set('Failed to load stock setup data.');
        this.loading.set(false);
      },
    });
  }

  onGroupSelectionChange(groupId: string): void {
    this.selectedGroupId.set(groupId);
    this.filtersForm.patchValue({ groupId });

    if (!groupId) {
      this.summary.set(null);
      this.history.set([]);
      this.historyTotal.set(0);
      this.stockCreateUsed.set(0);
      this.variantStockInfo.set([]);
      return;
    }

    this.loadStockData(groupId);
  }

  loadStockData(groupId: string): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    this.historyTablePageIndex.set(0);
    this.allHistoryLoaded.set(false);

    const requests: any = {
      summary: this.stockService.getSummary(groupId),
      costing: this.stockService.getCostingMethodConfig(groupId),
      history: this.stockService.getHistory({
        groupId,
        page: 1,
        limit: this.historyTablePageSize(),
      }),
    };

    // Load variant stock info for ATTRIBUTE/HYBRID groups
    if (this.showsVariantBreakdown()) {
      requests.variantStock = this.stockService.getVariantStockSummary(groupId);
    }

    forkJoin(requests).subscribe({
      next: (response: any) => {
        const { summary, costing, history, variantStock } = response;
        const pagination = history.pagination;
        this.summary.set(summary.data);
        this.historyTotal.set(Number(pagination.total || 0));
        this.stockCreateUsed.set(Number(pagination.total || 0));
        this.canLoadAllHistory.set(Boolean(pagination.canLoadAll) && Number(pagination.total || 0) <= 5000);
        this.allHistoryLoaded.set(Number(pagination.total || 0) <= 500);

        // Set variant stock info if loaded
        if (variantStock) {
          this.variantStockInfo.set(variantStock.data || []);
        } else {
          this.variantStockInfo.set([]);
        }

        if (Number(pagination.total || 0) <= 500 && Boolean(pagination.hasMore)) {
          this.stockService.getHistory({
            groupId,
            page: 1,
            limit: Number(pagination.total || 0),
          }).subscribe({
            next: (allRes) => this.history.set(allRes.data || []),
          });
        } else {
          this.history.set(history.data || []);
        }

        this.reorderForm.patchValue({
          reorderLevel: summary.data.reorderLevel,
        });
        this.costingForm.patchValue({
          costingMethod: costing.data.effectiveMethod,
        });
        // Mark form as pristine to enable dirty detection
        this.reorderForm.markAsPristine();
        this.costingForm.markAsPristine();
        this.loading.set(false);
      },
      error: () => {
        this.errorMessage.set('Failed to load stock summary/history.');
        this.loading.set(false);
      },
    });
  }


  calculateMarginPercent(cost: number, selling: number): number {
    const safeSelling = Number(selling || 0);
    const safeCost = Number(cost || 0);
    if (!Number.isFinite(safeSelling) || safeSelling <= 0) {
      return 0;
    }
    return ((safeSelling - safeCost) / safeSelling) * 100;
  }

  calculateMarkupPercent(cost: number, selling: number): number {
    const safeSelling = Number(selling || 0);
    const safeCost = Number(cost || 0);
    if (!Number.isFinite(safeCost) || safeCost <= 0) {
      return 0;
    }
    return ((safeSelling - safeCost) / safeCost) * 100;
  }

  onHistoryTableQueryChange(query: GomTableQuery): void {
    if (this.historyTableDataMode() !== 'server') {
      return;
    }

    const groupId = this.selectedGroupId();
    if (!groupId) {
      return;
    }

    const normalizedSearch = String(query.searchTerm || '').trim().toUpperCase();
    const movementType = ['IN', 'OUT', 'ADJUST'].includes(normalizedSearch)
      ? (normalizedSearch as 'IN' | 'OUT' | 'ADJUST')
      : undefined;

    this.loading.set(true);
    this.stockService.getHistory({
      groupId,
      page: query.pageIndex + 1,
      limit: query.pageSize,
      transactionType: movementType,
    }).subscribe({
      next: (res) => {
        this.allHistoryLoaded.set(false);
        this.history.set(res.data || []);
        this.historyTotal.set(res.pagination.total);
        this.stockCreateUsed.set(Number(res.pagination.total || 0));
        this.canLoadAllHistory.set(Boolean(res.pagination.canLoadAll) && Number(res.pagination.total || 0) <= 5000);
        this.historyTablePageIndex.set(query.pageIndex);
        this.historyTablePageSize.set(query.pageSize);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  loadAllHistory(): void {
    const groupId = this.selectedGroupId();
    if (!groupId || this.historyTotal() > 5000) {
      return;
    }

    this.loading.set(true);
    this.stockService.getHistory({
      groupId,
      page: 1,
      limit: this.historyTotal(),
    }).subscribe({
      next: (res) => {
        this.history.set(res.data || []);
        this.historyTotal.set(res.pagination.total);
        this.stockCreateUsed.set(Number(res.pagination.total || 0));
        this.canLoadAllHistory.set(false);
        this.allHistoryLoaded.set(true);
        this.historyTablePageIndex.set(0);
        this.loading.set(false);
      },
      error: () => this.loading.set(false),
    });
  }

  openAddStock(): void {
    if (!this.canCreateStock()) {
      return;
    }

    const remaining = this.stockCreateRemaining();
    if (remaining !== null && remaining <= 0) {
      const limit = this.stockCreateLimit();
      this.toast.error(`Stock entry limit reached. You have used ${this.stockCreateUsed()} of ${limit} allowed entries this month.`);
      return;
    }

    if (!this.selectedGroupId()) {
      this.toast.warning('Please select a group first.');
      return;
    }

    // Load pricing fields from selected group
    const selectedGroup = this.groups().find((g) => g._id === this.selectedGroupId());
    if (selectedGroup?.resolvedFields?.length) {
      this.currentGroupPricingFields.set(selectedGroup.resolvedFields);
      this.syncPricingForm(selectedGroup.resolvedFields);
      this.syncBulkVariantPricingForm(selectedGroup.resolvedFields);
    } else {
      this.currentGroupPricingFields.set([]);
      this.syncPricingForm([]);
      this.syncBulkVariantPricingForm([]);
    }

    if (this.isVariantTrackedGroup()) {
      this.loadGroupVariants(this.selectedGroupId());
    } else {
      this.groupVariants.set([]);
      this.variantAvailableMap.set({});
      this.variantAllocationQtys.set({});
    }

    this.setDefaultUnitIfNeeded();
    this.addStockOpen.set(true);
  }

  openCorrection(): void {
    if (!this.canCreateStock()) {
      return;
    }

    if (!this.selectedGroupId()) {
      this.toast.warning('Please select a group first.');
      return;
    }

    if (this.isVariantTrackedGroup()) {
      this.loadGroupVariants(this.selectedGroupId());
    } else {
      this.groupVariants.set([]);
    }

    this.correctionForm.reset({
      quantityDelta: null,
      unitId: this.baseUnitId(),
      variantId: '',
      correctionReason: 'DAMAGE',
      notes: '',
    });

    this.correctionOpen.set(true);
  }

  closeCorrection(): void {
    this.correctionOpen.set(false);
  }

  closeAddStock(): void {
    this.addStockOpen.set(false);
    this.currentGroupPricingFields.set([]);
    this.syncPricingForm([]);
    this.syncBulkVariantPricingForm([]);
    this.variantPricingForms.set({});
    this.bulkPricingApplyMode.set('EMPTY_ONLY');
    this.variantPricingMode.set('NONE');
    
    this.addStockForm.reset({
      vendorId: '',
      baseQuantity: null,
      baseUnit: this.baseUnitId() || '',
      subQuantity: null,
      subUnit: '',
      notes: '',
    }, { emitEvent: true });
    // Re-enable baseUnit in case it was disabled
    this.addStockForm.controls.baseUnit.disable();
  }

  saveCorrection(): void {
    this.correctionForm.markAllAsTouched();
    if (this.correctionForm.invalid || !this.selectedGroupId()) {
      return;
    }

    const raw = this.correctionForm.getRawValue();
    const quantityDelta = Number(raw.quantityDelta || 0);
    const correctionReason = raw.correctionReason || 'DAMAGE';
    const unitId = String(raw.unitId || '').trim();
    const variantId = String(raw.variantId || '').trim();
    const notes = String(raw.notes || '').trim();

    if (!Number.isFinite(quantityDelta) || quantityDelta <= 0) {
      this.toast.error('Reduction quantity must be greater than zero.');
      return;
    }

    if (!unitId) {
      this.toast.error('Please select a unit.');
      return;
    }

    if (this.isVariantTrackedGroup() && !variantId) {
      this.toast.error('Please select a variant for this group.');
      return;
    }

    if (correctionReason === 'OTHER' && !notes) {
      this.toast.error('Notes are required when reason is Other.');
      return;
    }

    const payload: AdjustStockPayload = {
      groupId: this.selectedGroupId(),
      quantityDelta,
      unitId,
      correctionReason,
      notes: notes || undefined,
    };

    if (variantId) {
      payload.variantId = variantId;
    }

    this.saving.set(true);
    this.stockService.adjustStock(payload).subscribe({
      next: () => {
        this.toast.success('Stock correction recorded successfully.');
        this.closeCorrection();
        this.loadStockData(this.selectedGroupId());
        this.saving.set(false);
      },
      error: (error) => {
        this.toast.error(this.extractApiMessage(error) || 'Failed to record stock correction.');
        this.saving.set(false);
      },
    });
  }

  private syncPricingForm(fields: Array<{ fieldId: string; key: string; type: 'NUMBER' | 'PERCENTAGE'; value: number }>): void {
    Object.keys(this.pricingForm.controls).forEach((key) => this.pricingForm.removeControl(key));

    fields.forEach((field) => {
      this.pricingForm.addControl(
        field.key,
        // Pricing inputs in Add Stock should start empty so users enter values relevant to this stock event.
        this.fb.control<number | null>(null, [Validators.required, Validators.min(0)])
      );
    });
  }

  private syncBulkVariantPricingForm(fields: Array<{ fieldId: string; key: string; type: 'NUMBER' | 'PERCENTAGE'; value: number }>): void {
    Object.keys(this.bulkVariantPricingForm.controls).forEach((key) => this.bulkVariantPricingForm.removeControl(key));

    fields.forEach((field) => {
      this.bulkVariantPricingForm.addControl(
        field.key,
        this.fb.control<number | null>(null, [Validators.min(0)])
      );
    });
  }

  getAllocatedVariants(): StockVariantItem[] {
    return this.groupVariants().filter((variant) => this.getAllocationQty(variant._id) > 0);
  }

  setVariantPricingMode(mode: 'NONE' | 'BULK' | 'CUSTOM'): void {
    this.variantPricingMode.set(mode);
  }

  setBulkPricingApplyMode(mode: 'EMPTY_ONLY' | 'OVERWRITE_ALL'): void {
    this.bulkPricingApplyMode.set(mode);
  }

  applyBulkPricingToAllocatedVariants(): void {
    const activeVariants = this.getAllocatedVariants();
    if (!activeVariants.length) {
      this.toast.warning('Allocate quantity to at least one variant first.');
      return;
    }

    const bulkValues = this.bulkVariantPricingForm.getRawValue();
    const candidateKeys = this.currentGroupPricingFields()
      .map((field) => field.key)
      .filter((key) => {
        const value = bulkValues[key];
        return value !== null && value !== undefined && Number.isFinite(Number(value));
      });

    if (!candidateKeys.length) {
      this.toast.warning('Enter at least one pricing value to apply.');
      return;
    }

    const onlyEmpty = this.bulkPricingApplyMode() === 'EMPTY_ONLY';
    let updatedFieldCount = 0;

    activeVariants.forEach((variant) => {
      const pricingForm = this.getVariantPricingForm(variant._id);
      candidateKeys.forEach((key) => {
        const control = pricingForm.controls[key];
        if (!control) {
          return;
        }

        const existing = control.value;
        const hasExistingValue = existing !== null && existing !== undefined && Number.isFinite(Number(existing));
        if (onlyEmpty && hasExistingValue) {
          return;
        }

        const nextValue = Number(bulkValues[key]);
        control.setValue(Number.isFinite(nextValue) ? nextValue : null);
        updatedFieldCount += 1;
      });
    });

    if (!updatedFieldCount) {
      this.toast.warning('No pricing fields were updated. Try Overwrite all mode.');
      return;
    }

    this.toast.success(`Applied pricing to ${updatedFieldCount} field value${updatedFieldCount === 1 ? '' : 's'}.`);
  }

  saveAddStock(): void {
    if (!this.canCreateStock()) {
      return;
    }

    this.pricingForm.markAllAsTouched();
    if (this.vendorManagementEnabled() && !String(this.addStockForm.controls.vendorId.value || '').trim()) {
      this.addStockForm.controls.vendorId.markAsTouched();
      this.toast.error('Select a vendor before adding stock.');
      return;
    }

    // ─── Variant-tracked group path (ATTRIBUTE / HYBRID) ───
    if (this.isVariantTrackedGroup()) {
      this.saveAddStockForVariantTrackedGroup();
      return;
    }

    // ─── Measured group path ───
    this.addStockForm.markAllAsTouched();
    if (this.addStockForm.invalid || this.pricingForm.invalid || !this.selectedGroupId()) {
      return;
    }

    const validationError = this.getAddStockValidationError();
    if (validationError) {
      this.toast.error(validationError);
      return;
    }

    const finalQty = this.getFinalConvertedQuantity();
    if (finalQty === null || !Number.isFinite(finalQty) || finalQty <= 0) {
      this.toast.error('Invalid quantity. Please check your entries.');
      return;
    }

    const baseId = this.baseUnitId();
    if (!baseId) {
      this.toast.error('Base unit not found for this group.');
      return;
    }

    const pricingFieldValues = this.pricingForm.getRawValue();
    const stockRequest = this.stockService.addStock({
      groupId: this.selectedGroupId(),
      ...(this.vendorManagementEnabled() ? { vendorId: String(this.addStockForm.controls.vendorId.value || '') } : {}),
      quantity: finalQty,
      unitId: baseId,
      costComponents: this.buildCostComponentsPayload(pricingFieldValues),
      notes: String(this.addStockForm.getRawValue().notes || '').trim() || undefined,
    });

    this.saving.set(true);
    this.executeStockSaveRequest(stockRequest);
  }

  private saveAddStockForVariantTrackedGroup(): void {
    const groupId = this.selectedGroupId();
    if (!groupId) {
      return;
    }

    if (this.vendorManagementEnabled() && !String(this.addStockForm.controls.vendorId.value || '').trim()) {
      this.addStockForm.controls.vendorId.markAsTouched();
      this.toast.error('Select a vendor before adding stock.');
      return;
    }

    const allocError = this.allocationValidationError();
    if (allocError) {
      this.toast.error(allocError);
      return;
    }

    const baseId = this.baseUnitId();
    if (!baseId) {
      this.toast.error('Base unit not found for this group.');
      return;
    }

    const notes = String(this.addStockForm.getRawValue().notes || '').trim() || undefined;
    const allocations = this.groupVariants()
      .map((v) => ({ variantId: v._id, quantity: Number(this.variantAllocationQtys()[v._id] || 0), variant: v }))
      .filter((a) => a.quantity > 0);

    const dedupedAllocations = allocations.reduce<Array<{ variantId: string; quantity: number; variant: StockVariantItem }>>((acc, item) => {
      const existing = acc.find((x) => x.variantId === item.variantId);
      if (existing) {
        existing.quantity += item.quantity;
      } else {
        acc.push({ ...item });
      }
      return acc;
    }, []);

    if (!dedupedAllocations.length) {
      this.toast.error('Allocate quantity to at least one variant.');
      return;
    }

    const pricingMode = this.variantPricingMode();
    if (pricingMode === 'BULK' && this.bulkVariantPricingForm.invalid) {
      this.bulkVariantPricingForm.markAllAsTouched();
      return;
    }

    if (pricingMode === 'CUSTOM') {
      const invalidVariant = dedupedAllocations.find((a) => this.getVariantPricingForm(a.variantId).invalid);
      if (invalidVariant) {
        this.getVariantPricingForm(invalidVariant.variantId).markAllAsTouched();
        return;
      }
    }

    const bulkValues = this.bulkVariantPricingForm.getRawValue();
    const pricingKeys = this.currentGroupPricingFields().map((field) => field.key);
    const bulkValuesAsRecord = pricingKeys.reduce<Record<string, number | null>>((acc, key) => {
      const raw = bulkValues[key];
      acc[key] = raw === null || raw === undefined ? null : Number(raw);
      return acc;
    }, {});

    if (pricingMode === 'BULK') {
      const hasAtLeastOneBulkValue = pricingKeys.some((key) => {
        const value = bulkValuesAsRecord[key];
        return value !== null && value !== undefined && Number.isFinite(Number(value));
      });
      if (!hasAtLeastOneBulkValue) {
        this.toast.warning('Enter at least one bulk pricing value or switch to No pricing update.');
        return;
      }
    }

    const requests = dedupedAllocations.map((allocation) => {
      let variantPricingValues: Record<string, number | null> = {};
      if (pricingMode === 'BULK') {
        variantPricingValues = bulkValuesAsRecord;
      } else if (pricingMode === 'CUSTOM') {
        variantPricingValues = this.getVariantPricingForm(allocation.variantId).getRawValue();
      }

      return this.stockService.addStock({
        groupId,
        ...(this.vendorManagementEnabled() ? { vendorId: String(this.addStockForm.controls.vendorId.value || '') } : {}),
        quantity: allocation.quantity * Number(allocation.variant.quantity || 0),
        unitId: allocation.variant.unitId || baseId,
        variantId: allocation.variantId,
        costComponents: this.buildCostComponentsPayload(variantPricingValues),
        notes,
      });
    });

    this.saving.set(true);
    from(requests).pipe(
      concatMap((request) => request),
      toArray()
    ).subscribe({
      next: () => {
        this.toast.success('Stock added successfully.');
        this.closeAddStock();
        this.loadStockData(groupId);
        this.saving.set(false);
      },
      error: (error) => {
        this.toast.error(this.extractApiMessage(error) || 'Failed to add stock for one or more variants.');
        this.saving.set(false);
      },
    });
  }

  saveReorderLevel(): void {
    this.reorderForm.markAllAsTouched();
    if (this.reorderForm.invalid || !this.selectedGroupId()) {
      return;
    }

    const reorderLevel = Number(this.reorderForm.controls.reorderLevel.value);
    this.saving.set(true);

    this.stockService.updateReorderLevel(this.selectedGroupId(), reorderLevel).subscribe({
      next: () => {
        this.toast.success('Reorder level updated.');
        this.reorderForm.markAsPristine();
        this.loadStockData(this.selectedGroupId());
        this.saving.set(false);
      },
      error: () => {
        this.toast.error('Failed to update reorder level.');
        this.saving.set(false);
      },
    });
  }

  saveCostingMethod(): void {
    this.costingForm.markAllAsTouched();
    if (this.costingForm.invalid || !this.selectedGroupId()) {
      return;
    }

    const costingMethod = this.costingForm.controls.costingMethod.value;
    if (!costingMethod) {
      return;
    }

    this.saving.set(true);
    this.stockService.updateGroupCostingMethod(this.selectedGroupId(), costingMethod).subscribe({
      next: () => {
        this.toast.success('Costing method updated.');
        this.costingForm.markAsPristine();
        this.loadStockData(this.selectedGroupId());
        this.saving.set(false);
      },
      error: (error) => {
        this.toast.error(this.extractApiMessage(error) || 'Failed to update costing method.');
        this.saving.set(false);
      },
    });
  }

  onRowAction(event: { actionKey: string; row: GomTableRow }): void {
    const id = typeof event.row['_id'] === 'string' ? event.row['_id'] : '';
    const entry = this.history().find((item) => item._id === id);
    if (!entry) {
      return;
    }

    if (event.actionKey === 'view-details') {
      this.openStockHistoryDetails(entry);
    } else if (event.actionKey === 'edit') {
      this.openEditStock(entry);
    }
  }

  openStockHistoryDetails(entry: StockHistoryEntry): void {
    this.selectedStockDetailsEntry.set(entry);
    this.stockDetailsOpen.set(true);
  }

  closeStockHistoryDetails(): void {
    this.stockDetailsOpen.set(false);
    this.selectedStockDetailsEntry.set(null);
  }

  getCostFormula(entry: StockHistoryEntry): string {
    const components = entry.costComponents || [];
    if (!components.length) {
      return 'No pricing inputs were captured for this movement.';
    }

    const labels = components.map((component) => this.getCostComponentLabel(component.label, component.key));
    const total = Number(entry.costSummary?.totalCost || 0);
    return `${labels.join(' + ')} = ${this.formatCurrency(total)}`;
  }

  getCostPerBaseFormula(entry: StockHistoryEntry): string {
    const costPerBase = Number(entry.costSummary?.costPerBaseUnit || 0);
    const totalCost = Number(entry.costSummary?.totalCost || 0);
    const baseQty = Number(entry.convertedQuantityInBase || 0);

    if (!Number.isFinite(baseQty) || baseQty === 0) {
      return `Cost per base unit: ${this.formatCurrency(costPerBase)}`;
    }

    return `${this.formatCurrency(totalCost)} / ${this.formatNumber(baseQty)} = ${this.formatCurrency(costPerBase)}`;
  }

  private formatHistoryQuantity(entry: StockHistoryEntry): string {
    const main = `${this.formatNumber(entry.quantity)} ${entry.unitId?.symbol || ''}`.trim();
    const base = Number(entry.convertedQuantityInBase || 0);
    if (!Number.isFinite(base)) {
      return main;
    }
    if (Math.abs(Number(entry.quantity || 0) - base) < 0.0001) {
      return main;
    }
    const baseUnitSymbol = this.getBaseUnitSymbol();
    return `${main} (${this.formatNumber(base)} ${baseUnitSymbol || 'base'})`;
  }

  getCostComponentLabel(label: string | undefined, key: string): string {
    const source = String(label || key || '').trim();
    if (!source) {
      return 'Component';
    }

    return source
      .replace(/([a-z])([A-Z])/g, '$1 $2')
      .replaceAll('_', ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .replace(/^./, (char) => char.toUpperCase());
  }

  formatCurrency(value: number): string {
    if (!Number.isFinite(value)) {
      return '-';
    }

    return value.toLocaleString(undefined, {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }

  openEditStock(entry: StockHistoryEntry): void {
    this.selectedHistoryEntryId.set(entry._id);
    this.editStockForm.reset({
      vendorId: entry.vendorId || entry.vendor?._id || '',
      quantity: entry.quantity,
      unitId: entry.unitId?._id || '',
      notes: entry.notes || '',
    });
    this.editStockOpen.set(true);
  }

  closeEditStock(): void {
    this.editStockOpen.set(false);
    this.selectedHistoryEntryId.set(null);
  }

  saveEditStock(): void {
    if (!this.canUpdateStock()) {
      return;
    }

    this.editStockForm.markAllAsTouched();
    const entryId = this.selectedHistoryEntryId();

    if (this.editStockForm.invalid || !entryId) {
      return;
    }
    if (this.vendorManagementEnabled() && !String(this.editStockForm.controls.vendorId.value || '').trim()) {
      this.editStockForm.controls.vendorId.markAsTouched();
      return;
    }

    const formValue = this.editStockForm.getRawValue();
    this.saving.set(true);

    this.stockService.updateStockEntry(entryId, {
      ...(this.vendorManagementEnabled() ? { vendorId: formValue.vendorId || '' } : {}),
      quantity: Number(formValue.quantity),
      unitId: formValue.unitId || '',
      notes: formValue.notes?.trim() || undefined,
    }).subscribe({
      next: () => {
        this.toast.success('Stock entry updated successfully.');
        this.closeEditStock();
        this.loadStockData(this.selectedGroupId());
        this.saving.set(false);
      },
      error: (error) => {
        this.toast.error(this.extractApiMessage(error) || 'Failed to update stock entry.');
        this.saving.set(false);
      },
    });
  }

  cancelDeleteStock(): void {
    this.deleteStockConfirmOpen.set(false);
    this.selectedHistoryEntryId.set(null);
  }

  confirmDeleteStock(): void {
    if (!this.canDeleteStock()) {
      return;
    }

    const entryId = this.selectedHistoryEntryId();
    if (!entryId) {
      return;
    }

    this.saving.set(true);
    this.deleteStockConfirmOpen.set(false);

    this.stockService.deleteStockEntry(entryId).subscribe({
      next: () => {
        this.toast.success('Stock entry deleted successfully.');
        this.selectedHistoryEntryId.set(null);
        this.loadStockData(this.selectedGroupId());
        this.saving.set(false);
      },
      error: (error) => {
        this.toast.error(this.extractApiMessage(error) || 'Failed to delete stock entry.');
        this.saving.set(false);
      },
    });
  }

  getDeleteMessage(): string {
    return 'Are you sure you want to delete this stock history entry?';
  }

  isAddStockSaveDisabled(): boolean {
    if (this.saving() || !this.selectedGroupId()) return true;
    if (this.vendorManagementEnabled() && !String(this.addStockForm.controls.vendorId.value || '').trim()) return true;
    if (this.isVariantTrackedGroup()) {
      const activeVariants = this.groupVariants().filter((v) => this.getAllocationQty(v._id) > 0);
      if (!activeVariants.length) {
        return true;
      }

      const mode = this.variantPricingMode();
      if (mode === 'BULK') {
        return this.allocationBaseTotal() <= 0 || !!this.allocationValidationError() || this.bulkVariantPricingForm.invalid;
      }

      if (mode === 'CUSTOM') {
        const hasInvalidVariantForm = activeVariants.some((v) => this.getVariantPricingForm(v._id).invalid);
        return this.allocationBaseTotal() <= 0 || !!this.allocationValidationError() || hasInvalidVariantForm;
      }

      return this.allocationBaseTotal() <= 0 || !!this.allocationValidationError();
    }
    return this.addStockForm.invalid || this.pricingForm.invalid || !!this.getAddStockValidationError();
  }

  isEditStockSaveDisabled(): boolean {
    const missingVendor = this.vendorManagementEnabled()
      && !String(this.editStockForm.controls.vendorId.value || '').trim();
    return this.saving() || !this.canUpdateStock() || this.editStockForm.invalid || !this.selectedHistoryEntryId() || missingVendor;
  }

  isCorrectionSaveDisabled(): boolean {
    return this.saving() || this.correctionForm.invalid || !this.selectedGroupId();
  }

  shouldShowIcon(mode: GomButtonContentMode): boolean {
    return showButtonIcon(mode);
  }

  shouldShowText(mode: GomButtonContentMode): boolean {
    return showButtonText(mode);
  }

  private extractApiMessage(error: unknown): string {
    const maybeMessage = (error as { error?: { message?: string } })?.error?.message;
    return typeof maybeMessage === 'string' ? maybeMessage : '';
  }

  private setDefaultUnitIfNeeded(): void {
    const baseId = this.baseUnitId();
    this.addStockForm.patchValue({ baseUnit: baseId || '' }, { emitEvent: false });

    const subUnit = String(this.addStockForm.controls.subUnit.value || '').trim();
    const validSubUnit = this.subUnitOptions().some((item) => item.value === subUnit);
    if (!validSubUnit) {
      this.addStockForm.patchValue({ subUnit: '' }, { emitEvent: false });
    }
  }

  getBaseUnitSymbol(): string {
    const baseId = this.baseUnitId();
    if (!baseId) {
      return '';
    }

    return this.units().find((unit) => unit._id === baseId)?.symbol || '';
  }

  getFinalConvertedQuantity(): number | null {
    const safeBase = this.getPositiveNumber(this.addStockForm.controls.baseQuantity.value);
    const safeSub = this.getPositiveNumber(this.addStockForm.controls.subQuantity.value);
    const subUnitId = String(this.addStockForm.controls.subUnit.value || '').trim();

    const convertedSub = this.convertSubQuantityToBase(safeSub, subUnitId);
    const total = safeBase + convertedSub;
    return total > 0 ? total : null;
  }

  private getAddStockValidationError(): string | null {
    const baseValue = this.addStockForm.controls.baseQuantity.value;
    const subValue = this.addStockForm.controls.subQuantity.value;
    const subUnitId = String(this.addStockForm.controls.subUnit.value || '').trim();

    const baseQty = Number(baseValue ?? 0);
    const subQty = Number(subValue ?? 0);
    const hasBase = Number.isFinite(baseQty) && baseQty > 0;
    const hasSubQty = Number.isFinite(subQty) && subQty > 0;

    if (!hasBase && !hasSubQty) {
      return 'Enter base quantity or additional quantity.';
    }

    if (hasSubQty && !subUnitId) {
      return 'Please select a unit for additional quantity.';
    }

    return null;
  }

  private getPositiveNumber(value: unknown): number {
    const parsed = Number(value ?? 0);
    return Number.isFinite(parsed) && parsed > 0 ? parsed : 0;
  }

  private convertSubQuantityToBase(subQuantity: number, subUnitId: string): number {
    if (subQuantity <= 0 || !subUnitId) {
      return 0;
    }

    const subUnit = this.units().find((u) => u._id === subUnitId);
    if (!subUnit) {
      return 0;
    }

    const factor = Number(subUnit.conversionFactor ?? 0);
    if (!Number.isFinite(factor) || factor <= 0) {
      return 0;
    }

    return factor >= 1 ? subQuantity / factor : subQuantity * factor;
  }

  formatNumber(value: number): string {
    return Number.isFinite(value) ? value.toLocaleString(undefined, { maximumFractionDigits: 4 }) : '-';
  }

  private buildCostComponentsPayload(pricingFieldValues: Record<string, number | null>): Array<{ key: string; label: string; value: number; isRequired: boolean }> {
    return this.currentGroupPricingFields()
      .map((field) => {
        const raw = pricingFieldValues[field.key];
        if (raw === null || raw === undefined) return null;
        const rawValue = Number(raw);
        if (!Number.isFinite(rawValue)) return null;
        return { key: field.key, label: field.key, value: rawValue, isRequired: false };
      })
      .filter((item): item is { key: string; label: string; value: number; isRequired: boolean } => !!item);
  }

  private executeStockSaveRequest(stockRequest: Observable<unknown>): void {
    const sourceGroupId = this.selectedGroupId();
    if (!sourceGroupId) {
      this.toast.warning('Please select a group first.');
      return;
    }

    stockRequest.subscribe({
      next: () => {
        this.toast.success('Stock added successfully.');
        this.closeAddStock();
        this.loadStockData(sourceGroupId);
        this.saving.set(false);
      },
      error: () => {
        this.toast.error('Failed to add stock.');
        this.saving.set(false);
      },
    });
  }
  private loadGroupVariants(groupId: string): void {
    this.groupVariants.set([]);
    this.variantAllocationQtys.set({});
    this.variantAvailableMap.set({});
    this.variantPricingForms.set({});

    this.stockService.listVariantsByGroup(groupId).subscribe({
      next: (res) => {
        this.groupVariants.set(res.data || []);
        const pricingForms: Record<string, PricingRecordForm> = {};
        (res.data || []).forEach((variant) => {
          pricingForms[variant._id] = this.createPricingFormForFields(this.currentGroupPricingFields());
        });
        this.variantPricingForms.set(pricingForms);
        this.stockService.getVariantStockSummary(groupId).subscribe({
          next: (stockRes) => {
            const map: Record<string, number> = {};
            (stockRes.data || []).forEach((item: VariantStockInfo) => {
              map[item.variantId] = Math.max(0, item.available);
            });
            this.variantAvailableMap.set(map);
          },
          error: () => {},
        });
      },
      error: () => {},
    });
  }

  onAllocationInput(variantId: string, event: Event): void {
    const value = Number((event.target as HTMLInputElement).value);
    const qty = Math.max(0, Number.isFinite(value) ? value : 0);
    this.variantAllocationQtys.update((current) => ({
      ...current,
      [variantId]: qty,
    }));
  }

  getAllocationQty(variantId: string): number {
    return Number(this.variantAllocationQtys()[variantId] || 0);
  }

  getVariantAvailable(variantId: string): string {
    const map = this.variantAvailableMap();
    if (!(variantId in map)) return '–';
    return String(Math.max(0, Number(map[variantId] || 0)));
  }

  getVariantUnitSymbol(unitId: string): string {
    return this.units().find((u) => u._id === unitId)?.symbol || '';
  }

  getVariantPricingForm(variantId: string): PricingRecordForm {
    const forms = this.variantPricingForms();
    const existing = forms[variantId];
    if (existing) {
      return existing;
    }

    const created = this.createPricingFormForFields(this.currentGroupPricingFields());
    this.variantPricingForms.set({
      ...forms,
      [variantId]: created,
    });
    return created;
  }

  private createPricingFormForFields(fields: Array<{ fieldId: string; key: string; type: 'NUMBER' | 'PERCENTAGE'; value: number }>): PricingRecordForm {
    const form = this.fb.record<FormControl<number | null>>({});
    fields.forEach((field) => {
      form.addControl(field.key, this.fb.control<number | null>(null, [Validators.min(0)]));
    });
    return form;
  }
}
