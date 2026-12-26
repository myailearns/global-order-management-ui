import { ChangeDetectionStrategy, Component, DestroyRef, OnInit, computed, inject, signal } from '@angular/core';
import { takeUntilDestroyed, toSignal } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { TranslateModule, TranslateService } from '@ngx-translate/core';
import {
  FormControlsModule,
  GomAlertToastService,
  GomButtonComponent,
  GomCardComponent,
  GomSelectOption,
} from '@gomlibs/ui';

import { AuthSessionService } from '../../../core/auth/auth-session.service';
import { PageHeadingComponent } from '../../../shared/components/page-heading/page-heading.component';
import {
  BarcodeConfig,
  BarcodeType,
  BarcodeValueSource,
  DeliveryService,
} from '../../delivery/delivery.service';

@Component({
  selector: 'gom-barcode-configs',
  standalone: true,
  imports: [
    ReactiveFormsModule,
    TranslateModule,
    FormControlsModule,
    GomButtonComponent,
    GomCardComponent,
    PageHeadingComponent,
  ],
  templateUrl: './barcode-configs.component.html',
  styleUrl: './barcode-configs.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BarcodeConfigsComponent implements OnInit {
  private readonly service = inject(DeliveryService);
  private readonly fb = inject(FormBuilder);
  private readonly toast = inject(GomAlertToastService);
  private readonly translate = inject(TranslateService);
  private readonly destroyRef = inject(DestroyRef);
  private readonly authSession = inject(AuthSessionService);

  readonly loading = signal(true);
  readonly saving = signal(false);
  readonly errorMessage = signal<string | null>(null);
  readonly sequenceStarted = signal(false);
  readonly canEdit = computed(() => this.authSession.hasFeature('barcode.config'));
  readonly initialValue = signal<BarcodeConfig>(this.defaultConfig());

  readonly barcodeTypes: GomSelectOption[] = [{ value: 'CODE128', label: 'CODE128' }];
  readonly barcodeSources: ReadonlyArray<{
    value: BarcodeValueSource;
    labelKey: string;
    descriptionKey: string;
  }> = [
    {
      value: 'VENBUZ_GENERATED',
      labelKey: 'barcodeSettings.sources.generated.label',
      descriptionKey: 'barcodeSettings.sources.generated.description',
    },
    {
      value: 'SKU',
      labelKey: 'barcodeSettings.sources.sku.label',
      descriptionKey: 'barcodeSettings.sources.sku.description',
    },
    {
      value: 'MANUAL',
      labelKey: 'barcodeSettings.sources.manual.label',
      descriptionKey: 'barcodeSettings.sources.manual.description',
    },
  ];

  readonly form = this.fb.nonNullable.group({
    autoGenerateBarcode: [true, Validators.required],
    barcodeType: ['CODE128' as BarcodeType, Validators.required],
    barcodeValueSource: ['VENBUZ_GENERATED' as BarcodeValueSource, Validators.required],
    startingNumber: [
      '200000000001',
      [Validators.required, Validators.pattern(/^[1-9]\d{0,14}$/)],
    ],
  });

  private readonly formValue = toSignal(this.form.valueChanges, {
    initialValue: this.form.getRawValue(),
  });
  readonly hasChanges = computed(
    () => {
      this.formValue();
      return !this.loading() && JSON.stringify(this.toConfig()) !== JSON.stringify(this.initialValue());
    }
  );
  readonly showsStartingNumber = computed(
    () => this.formValue()?.barcodeValueSource === 'VENBUZ_GENERATED'
  );

  ngOnInit(): void {
    this.updateStartingNumberValidation();
    this.form.controls.barcodeValueSource.valueChanges
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe(() => this.updateStartingNumberValidation());
    this.load();
  }

  load(): void {
    this.loading.set(true);
    this.errorMessage.set(null);
    this.service.getBarcodeConfig()
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          const config = response.data || this.defaultConfig();
          this.initialValue.set(this.normalizeConfig(config));
          this.sequenceStarted.set(Boolean(config.sequenceStarted));
          this.form.reset(this.initialValue());
          this.updateStartingNumberValidation();
          this.loading.set(false);
        },
        error: (error) => {
          this.loading.set(false);
          this.errorMessage.set(this.errorText(error, 'barcodeSettings.messages.loadError'));
        },
      });
  }

  setAutoGenerate(value: boolean): void {
    this.form.controls.autoGenerateBarcode.setValue(value);
    this.form.controls.autoGenerateBarcode.markAsDirty();
  }

  setBarcodeSource(value: BarcodeValueSource): void {
    this.form.controls.barcodeValueSource.setValue(value);
    this.form.controls.barcodeValueSource.markAsDirty();
  }

  save(): void {
    if (!this.canEdit() || this.saving() || !this.hasChanges()) {
      return;
    }

    this.form.markAllAsTouched();
    if (this.form.invalid) {
      this.errorMessage.set(this.translate.instant('barcodeSettings.messages.validationError'));
      return;
    }

    this.saving.set(true);
    this.errorMessage.set(null);
    this.service.updateBarcodeConfig(this.toConfig())
      .pipe(takeUntilDestroyed(this.destroyRef))
      .subscribe({
        next: (response) => {
          const config = this.normalizeConfig(response.data);
          this.initialValue.set(config);
          this.sequenceStarted.set(Boolean(response.data?.sequenceStarted));
          this.form.reset(config);
          this.saving.set(false);
          this.toast.success(this.translate.instant('barcodeSettings.messages.saved'));
        },
        error: (error) => {
          this.saving.set(false);
          this.errorMessage.set(this.errorText(error, 'barcodeSettings.messages.saveError'));
          this.toast.error(this.errorMessage() || this.translate.instant('barcodeSettings.messages.saveError'));
        },
      });
  }

  cancel(): void {
    this.form.reset(this.initialValue());
    this.errorMessage.set(null);
    this.updateStartingNumberValidation();
  }

  startingNumberError(): string {
    const control = this.form.controls.startingNumber;
    if (!this.showsStartingNumber() || !control.touched || !control.invalid) {
      return '';
    }

    if (control.hasError('required')) {
      return this.translate.instant('barcodeSettings.validation.startingNumberRequired');
    }
    if (control.hasError('pattern')) {
      return this.translate.instant('barcodeSettings.validation.startingNumberInvalid');
    }
    return '';
  }

  private updateStartingNumberValidation(): void {
    const control = this.form.controls.startingNumber;
    if (this.showsStartingNumber()) {
      control.setValidators([Validators.required, Validators.pattern(/^[1-9]\d{0,14}$/)]);
    } else {
      control.clearValidators();
    }
    control.updateValueAndValidity({ emitEvent: false });
  }

  private toConfig(): BarcodeConfig {
    const raw = this.form.getRawValue();
    return {
      autoGenerateBarcode: raw.autoGenerateBarcode,
      barcodeType: raw.barcodeType,
      barcodeValueSource: raw.barcodeValueSource,
      startingNumber: raw.startingNumber.trim(),
    };
  }

  private normalizeConfig(config: BarcodeConfig): BarcodeConfig {
    return {
      autoGenerateBarcode: config.autoGenerateBarcode !== false,
      barcodeType: config.barcodeType === 'CODE128' ? 'CODE128' : 'CODE128',
      barcodeValueSource: ['VENBUZ_GENERATED', 'SKU', 'MANUAL'].includes(config.barcodeValueSource)
        ? config.barcodeValueSource
        : 'VENBUZ_GENERATED',
      startingNumber: String(config.startingNumber || '200000000001'),
    };
  }

  private defaultConfig(): BarcodeConfig {
    return {
      autoGenerateBarcode: true,
      barcodeType: 'CODE128',
      barcodeValueSource: 'VENBUZ_GENERATED',
      startingNumber: '200000000001',
    };
  }

  private errorText(error: unknown, fallbackKey: string): string {
    const candidate = error as { error?: { message?: string } };
    return String(candidate?.error?.message || this.translate.instant(fallbackKey));
  }
}
