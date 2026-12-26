import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormArray, FormBuilder, FormGroup, ReactiveFormsModule, Validators } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  FormControlsModule,
  GomAlertToastService,
  GomButtonComponent,
  GomCardComponent,
  GomSelectOption,
} from '@gomlibs/ui';
import { startWith } from 'rxjs';

import { AuthSessionService } from '../../../core/auth/auth-session.service';
import { PageHeadingComponent } from '../../../shared/components/page-heading/page-heading.component';
import { DeliveryService, SkuAttributeComponent, SkuConfig } from '../../delivery/delivery.service';
import { VariantsService } from '../../product/variants/variants.service';

type AttributeForm = FormGroup<{
  key: import('@angular/forms').FormControl<string>;
  display: import('@angular/forms').FormControl<SkuAttributeComponent['display']>;
  nameLength: import('@angular/forms').FormControl<number>;
  valueLength: import('@angular/forms').FormControl<number>;
}>;

@Component({
  selector: 'gom-sku-configs',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    TranslateModule,
    FormControlsModule,
    GomButtonComponent,
    GomCardComponent,
    PageHeadingComponent,
  ],
  templateUrl: './sku-configs.component.html',
  styleUrl: './sku-configs.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class SkuConfigsComponent implements OnInit {
  private readonly service = inject(DeliveryService);
  private readonly variantsService = inject(VariantsService);
  private readonly fb = inject(FormBuilder);
  private readonly toast = inject(GomAlertToastService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly authSession = inject(AuthSessionService);

  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly sequenceStarted = signal(false);
  readonly initialValue = signal<SkuConfig>(this.defaultConfig());
  readonly attributeKeys = signal<GomSelectOption[]>([]);
  readonly canEdit = computed(() => this.authSession.hasFeature('sku.config'));
  readonly textModes: GomSelectOption[] = [
    { label: 'Full name', value: 'FULL' },
    { label: 'Shortened name', value: 'SHORT' },
    { label: 'Do not include', value: 'NONE' },
  ];
  readonly attributeDisplays: GomSelectOption[] = [
    { label: 'Attribute name and value', value: 'BOTH' },
    { label: 'Attribute name only', value: 'NAME' },
    { label: 'Attribute value only', value: 'VALUE' },
  ];

  readonly form = this.fb.nonNullable.group({
    autoGenerateSku: [true],
    source: ['AUTO' as SkuConfig['source']],
    separator: ['-', [Validators.required, Validators.maxLength(3)]],
    prefix: ['SKU', [Validators.maxLength(20), Validators.pattern(/^[A-Za-z0-9_-]*$/)]],
    groupNameMode: ['SHORT' as SkuConfig['groupNameMode']],
    groupNameLength: [5, [Validators.min(1), Validators.max(20)]],
    variantNameMode: ['SHORT' as SkuConfig['variantNameMode']],
    variantNameLength: [5, [Validators.min(1), Validators.max(20)]],
    attributeComponents: this.fb.array<AttributeForm>([]),
    measuredComponent: ['INCLUDE' as SkuConfig['measuredComponent']],
    sequenceStart: ['1', [Validators.required, Validators.pattern(/^[1-9]\d*$/), Validators.maxLength(12)]],
    sequencePadding: [5, [Validators.required, Validators.min(1), Validators.max(12)]],
  });

  private readonly formValue = toSignal(
    this.form.valueChanges.pipe(startWith(this.form.getRawValue())),
    { initialValue: this.form.getRawValue() }
  );
  readonly hasChanges = computed(() => {
    this.formValue();
    return !this.loading() && JSON.stringify(this.toConfig()) !== JSON.stringify(this.initialValue());
  });
  readonly isAutomatic = computed(() => this.formValue().source === 'AUTO');
  readonly previewSku = computed(() => {
    const config = this.toConfig();
    const samples = [];
    if (config.prefix) samples.push(config.prefix);
    if (config.groupNameMode !== 'NONE') {
      samples.push(this.shorten('T-SHIRT', config.groupNameMode, config.groupNameLength));
    }
    if (config.variantNameMode !== 'NONE') {
      samples.push(this.shorten('CLASSIC-M', config.variantNameMode, config.variantNameLength));
    }
    for (const attribute of config.attributeComponents.slice(0, 2)) {
      if (attribute.display === 'NAME' || attribute.display === 'BOTH') {
        samples.push(this.shorten(attribute.key, 'SHORT', attribute.nameLength));
      }
      if (attribute.display === 'VALUE' || attribute.display === 'BOTH') {
        samples.push(this.shorten('SAMPLE', 'SHORT', attribute.valueLength));
      }
    }
    if (config.measuredComponent === 'INCLUDE') samples.push('500G');
    samples.push(config.sequenceStart.padStart(config.sequencePadding, '0'));
    return samples.filter(Boolean).join(config.separator);
  });

  ngOnInit(): void {
    this.loadAttributeKeys();
    this.load();
  }

  get attributeForms(): FormArray<AttributeForm> {
    return this.form.controls.attributeComponents;
  }

  addAttribute(): void {
    const existingKeys = new Set(this.attributeForms.controls.map((control) => control.controls.key.value));
    const nextKey = this.attributeKeys().find((option) => !existingKeys.has(String(option.value)))?.value;
    this.attributeForms.push(this.createAttributeForm({
      key: String(nextKey || ''),
      display: 'BOTH',
      nameLength: 4,
      valueLength: 6,
    }));
  }

  removeAttribute(index: number): void {
    this.attributeForms.removeAt(index);
  }

  load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    this.service.getSkuConfig()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          const config = this.normalizeConfig(response.data || this.defaultConfig());
          this.initialValue.set(config);
          this.sequenceStarted.set(Boolean(response.data?.sequenceStarted));
          this.patchForm(config);
          this.loading.set(false);
        },
        error: (error) => {
          this.loading.set(false);
          this.errorMessage.set(this.errorText(error, 'skuSettings.messages.loadError'));
        },
      });
  }

  setAutomatic(value: boolean): void {
    this.form.controls.autoGenerateSku.setValue(value);
  }

  setSource(value: SkuConfig['source']): void {
    this.form.controls.source.setValue(value);
    this.form.controls.autoGenerateSku.setValue(value === 'AUTO');
  }

  save(): void {
    if (!this.canEdit() || this.saving() || !this.hasChanges()) return;
    this.form.markAllAsTouched();
    if (this.form.invalid) {
      this.errorMessage.set(this.translate.instant('skuSettings.messages.validationError'));
      return;
    }
    this.saving.set(true);
    this.errorMessage.set(null);
    this.service.updateSkuConfig(this.toConfig())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          const config = this.normalizeConfig(response.data);
          this.initialValue.set(config);
          this.sequenceStarted.set(Boolean(response.data?.sequenceStarted));
          this.patchForm(config);
          this.saving.set(false);
          this.toast.success(this.translate.instant('skuSettings.messages.saved'));
        },
        error: (error) => {
          this.saving.set(false);
          this.errorMessage.set(this.errorText(error, 'skuSettings.messages.saveError'));
          this.toast.error(this.errorMessage() || this.translate.instant('skuSettings.messages.saveError'));
        },
      });
  }

  cancel(): void {
    this.patchForm(this.initialValue());
    this.errorMessage.set(null);
  }

  private loadAttributeKeys(): void {
    this.variantsService.listGroups(1, 100)
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          const options = new Map<string, string>();
          for (const group of response.data || []) {
            for (const axis of group.optionAxes || []) {
              const key = String(axis.key || '').trim();
              if (key) options.set(key, `${axis.label} (${key})`);
            }
          }
          this.attributeKeys.set(
            [...options.entries()].map(([value, label]) => ({ value, label }))
          );
        },
        error: () => this.attributeKeys.set([]),
      });
  }

  private patchForm(config: SkuConfig): void {
    this.attributeForms.clear();
    config.attributeComponents.forEach((attribute) =>
      this.attributeForms.push(this.createAttributeForm(attribute))
    );
    this.form.patchValue({
      autoGenerateSku: config.autoGenerateSku,
      source: config.source,
      separator: config.separator,
      prefix: config.prefix,
      groupNameMode: config.groupNameMode,
      groupNameLength: config.groupNameLength,
      variantNameMode: config.variantNameMode,
      variantNameLength: config.variantNameLength,
      measuredComponent: config.measuredComponent,
      sequenceStart: config.sequenceStart,
      sequencePadding: config.sequencePadding,
    });
  }

  private createAttributeForm(attribute: SkuAttributeComponent): AttributeForm {
    return this.fb.nonNullable.group({
      key: [attribute.key, Validators.required],
      display: [attribute.display],
      nameLength: [attribute.nameLength, [Validators.min(1), Validators.max(20)]],
      valueLength: [attribute.valueLength, [Validators.min(1), Validators.max(20)]],
    });
  }

  private toConfig(): SkuConfig {
    const raw = this.form.getRawValue();
    return {
      autoGenerateSku: raw.autoGenerateSku,
      source: raw.source,
      separator: raw.separator,
      prefix: raw.prefix,
      groupNameMode: raw.groupNameMode,
      groupNameLength: raw.groupNameLength,
      variantNameMode: raw.variantNameMode,
      variantNameLength: raw.variantNameLength,
      attributeComponents: raw.attributeComponents.map((attribute) => ({
        key: attribute.key.trim(),
        display: attribute.display,
        nameLength: attribute.nameLength,
        valueLength: attribute.valueLength,
      })),
      measuredComponent: raw.measuredComponent,
      sequenceStart: raw.sequenceStart.trim(),
      sequencePadding: raw.sequencePadding,
    };
  }

  private normalizeConfig(config: SkuConfig): SkuConfig {
    const defaults = this.defaultConfig();
    return {
      ...defaults,
      ...config,
      attributeComponents: Array.isArray(config.attributeComponents)
        ? config.attributeComponents
        : [],
      sequenceStart: String(config.sequenceStart || defaults.sequenceStart),
    };
  }

  private defaultConfig(): SkuConfig {
    return {
      autoGenerateSku: true,
      source: 'AUTO',
      separator: '-',
      prefix: 'SKU',
      groupNameMode: 'SHORT',
      groupNameLength: 5,
      variantNameMode: 'SHORT',
      variantNameLength: 5,
      attributeComponents: [],
      measuredComponent: 'INCLUDE',
      sequenceStart: '1',
      sequencePadding: 5,
    };
  }

  private shorten(value: string, mode: SkuConfig['groupNameMode'], length: number): string {
    const normalized = String(value || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    return mode === 'SHORT' ? normalized.slice(0, length) : normalized;
  }

  private errorText(error: unknown, fallbackKey: string): string {
    const candidate = error as { error?: { message?: string } };
    return String(candidate?.error?.message || this.translate.instant(fallbackKey));
  }
}
