import {
  AfterViewChecked,
  ChangeDetectionStrategy,
  Component,
  ElementRef,
  QueryList,
  ViewChildren,
  computed,
  inject,
  input,
  signal,
} from '@angular/core';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { toSignal } from '@angular/core/rxjs-interop';
import { startWith } from 'rxjs';
import { TranslateModule } from '@ngx-translate/core';
import {
  FormControlsModule,
  GomAlertToastService,
  GomButtonComponent,
  GomSelectOption,
} from '@gomlibs/ui';
import JsBarcode from 'jsbarcode';
import jsPDF from 'jspdf';

import { Variant } from '../variants.service';

type LabelSize = '50X30' | '100X50';

@Component({
  selector: 'gom-barcode-labels',
  standalone: true,
  imports: [ReactiveFormsModule, TranslateModule, FormControlsModule, GomButtonComponent],
  templateUrl: './barcode-labels.component.html',
  styleUrl: './barcode-labels.component.scss',
  changeDetection: ChangeDetectionStrategy.OnPush,
})
export class BarcodeLabelsComponent implements AfterViewChecked {
  @ViewChildren('barcodeCanvas') private readonly barcodeCanvases?: QueryList<ElementRef<HTMLCanvasElement>>;

  private readonly fb = inject(FormBuilder);
  private readonly toast = inject(GomAlertToastService);
  private renderedKey = '';

  readonly variants = input.required<Variant[]>();
  readonly groupName = input('');
  readonly busy = signal(false);
  readonly downloading = signal(false);
  readonly labelSizes: GomSelectOption[] = [
    { label: '50 x 30 mm', value: '50X30' },
    { label: '100 x 50 mm', value: '100X50' },
  ];
  readonly optionsForm = this.fb.nonNullable.group({
    labelSize: ['50X30' as LabelSize],
    copies: [1, [Validators.required, Validators.min(1), Validators.max(100)]],
    includeBarcodeValue: [true],
    includeSku: [true],
    includePrice: [true],
  });
  private readonly optionValue = toSignal(
    this.optionsForm.valueChanges.pipe(startWith(this.optionsForm.getRawValue())),
    { initialValue: this.optionsForm.getRawValue() }
  );
  readonly printableVariants = computed(() =>
    this.variants().filter((variant) => !!String(variant.barcode || '').trim())
  );
  readonly missingBarcodeCount = computed(
    () => this.variants().length - this.printableVariants().length
  );
  readonly previewLabels = computed(() => {
    this.optionValue();
    return this.repeatForCopies(this.printableVariants(), this.optionsForm.controls.copies.value || 1);
  });

  ngAfterViewChecked(): void {
    const key = JSON.stringify({
      variants: this.printableVariants().map((item) => item._id + ':' + item.barcode),
      copies: this.optionsForm.controls.copies.value,
      labelSize: this.optionsForm.controls.labelSize.value,
      includeBarcodeValue: this.optionsForm.controls.includeBarcodeValue.value,
      includePrice: this.optionsForm.controls.includePrice.value,
      includeSku: this.optionsForm.controls.includeSku.value,
    });
    if (this.renderedKey === key || !this.barcodeCanvases) {
      return;
    }
    this.renderedKey = key;
    this.renderPreviewBarcodes();
  }

  print(): void {
    if (!this.canPrint()) {
      return;
    }

    this.busy.set(true);
    try {
      const labels = this.previewLabels()
        .map((variant) => this.buildLabelMarkup(variant, this.renderBarcodeDataUrl(variant.barcode || '')))
        .join('');
      const printWindow = window.open('', '_blank', 'width=900,height=700');
      if (!printWindow) {
        throw new Error('The browser blocked the print window.');
      }
      const size = this.optionsForm.controls.labelSize.value;
      const [width, height] = this.labelDimensions(size);
      printWindow.document.write(`<!doctype html>
        <html><head><title>Barcode Labels</title><style>
          @page { size: A4; margin: 8mm; }
          body { margin: 0; display: grid; grid-template-columns: repeat(auto-fill, ${width}mm); gap: 3mm; font-family: Arial, sans-serif; }
          .label { box-sizing: border-box; width: ${width}mm; height: ${height}mm; border: .2mm solid #ccc; padding: 2mm; display: grid; place-items: center; text-align: center; break-inside: avoid; }
          .label strong { font-size: 10pt; width: 100%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
          .label img { max-width: 100%; max-height: ${Math.max(12, height - 13)}mm; }
          .label small { font-size: 8pt; }
        </style></head><body>${labels}</body></html>`);
      printWindow.document.close();
      printWindow.focus();
      printWindow.print();
    } catch (error) {
      this.toast.error(this.errorMessage(error, 'Unable to print barcode labels.'));
    } finally {
      this.busy.set(false);
    }
  }

  downloadPdf(): void {
    if (!this.canPrint()) {
      return;
    }

    this.downloading.set(true);
    try {
      const doc = new jsPDF({ unit: 'mm', format: 'a4' });
      const [labelWidth, labelHeight] = this.labelDimensions(this.optionsForm.controls.labelSize.value);
      const pageWidth = doc.internal.pageSize.getWidth();
      const pageHeight = doc.internal.pageSize.getHeight();
      const margin = 8;
      const gap = 3;
      const columns = Math.max(1, Math.floor((pageWidth - margin * 2 + gap) / (labelWidth + gap)));
      const rows = Math.max(1, Math.floor((pageHeight - margin * 2 + gap) / (labelHeight + gap)));

      this.previewLabels().forEach((variant, index) => {
        const pageIndex = Math.floor(index / (columns * rows));
        if (pageIndex > 0 && index % (columns * rows) === 0) {
          doc.addPage();
        }
        const pageItemIndex = index % (columns * rows);
        const column = pageItemIndex % columns;
        const row = Math.floor(pageItemIndex / columns);
        const x = margin + column * (labelWidth + gap);
        const y = margin + row * (labelHeight + gap);
        const imageWidth = labelWidth - 4;
        const imageHeight = Math.min(labelHeight - 12, 18);

        doc.setDrawColor(180);
        doc.rect(x, y, labelWidth, labelHeight);
        doc.setFontSize(8);
        doc.text(this.truncate(variant.name, 34), x + labelWidth / 2, y + 5, { align: 'center' });
        doc.addImage(
          this.renderBarcodeDataUrl(variant.barcode || ''),
          'PNG',
          x + 2,
          y + 7,
          imageWidth,
          imageHeight,
          undefined,
          'FAST'
        );
        const metadata = [this.optionsForm.controls.includeSku.value ? variant.sku : null, this.optionsForm.controls.includePrice.value
          ? this.formatCurrency(variant.effectivePrice?.sellingPrice ?? variant.price.sellingPrice)
          : null].filter(Boolean).join(' | ');
        if (metadata) {
          doc.setFontSize(7);
          doc.text(metadata, x + labelWidth / 2, y + labelHeight - 2, { align: 'center' });
        }
      });

      doc.save(`barcode-labels-${new Date().toISOString().slice(0, 10)}.pdf`);
    } catch (error) {
      this.toast.error(this.errorMessage(error, 'Unable to download barcode PDF.'));
    } finally {
      this.downloading.set(false);
    }
  }

  private canPrint(): boolean {
    if (!this.optionsForm.valid || this.printableVariants().length === 0) {
      this.optionsForm.markAllAsTouched();
      this.toast.warning('Select at least one variant with a barcode and valid copies.');
      return false;
    }
    return true;
  }

  private renderPreviewBarcodes(): void {
    this.barcodeCanvases?.forEach((canvas, index) => {
      const variant = this.previewLabels()[index];
      if (variant?.barcode) {
        this.renderBarcode(canvas.nativeElement, variant.barcode);
      }
    });
  }

  private renderBarcode(canvas: HTMLCanvasElement, value: string): void {
    JsBarcode(canvas, value, {
      format: 'CODE128',
      displayValue: this.optionsForm.controls.includeBarcodeValue.value,
      fontSize: 24,
      margin: 8,
      width: 2,
      height: 70,
    });
  }

  private renderBarcodeDataUrl(value: string): string {
    const canvas = document.createElement('canvas');
    this.renderBarcode(canvas, value);
    return canvas.toDataURL('image/png');
  }

  private buildLabelMarkup(variant: Variant, barcodeDataUrl: string): string {
    const price = this.optionsForm.controls.includePrice.value
      ? `<small>${this.formatCurrency(variant.effectivePrice?.sellingPrice ?? variant.price.sellingPrice)}</small>`
      : '';
    const sku = this.optionsForm.controls.includeSku.value ? variant.sku || '' : '';
    const metadata = [sku, price ? price.replace(/<[^>]+>/g, '') : ''].filter(Boolean).join(' | ');
    return `<div class="label">
      <strong>${this.escapeHtml(variant.name)}</strong>
      <img src="${barcodeDataUrl}" alt="${this.escapeHtml(variant.barcode || '')}">
      <small>${this.escapeHtml(metadata)}</small>
    </div>`;
  }

  private repeatForCopies(variants: Variant[], copies: number): Variant[] {
    const normalizedCopies = Math.min(100, Math.max(1, Number(copies) || 1));
    return variants.flatMap((variant) =>
      Array.from({ length: normalizedCopies }, () => variant)
    );
  }

  private labelDimensions(size: LabelSize): [number, number] {
    return size === '100X50' ? [100, 50] : [50, 30];
  }

  private formatCurrency(value: number): string {
    return `Rs ${Number(value || 0).toFixed(2)}`;
  }

  private truncate(value: string, length: number): string {
    const normalized = String(value || '');
    return normalized.length <= length ? normalized : `${normalized.slice(0, length - 1)}…`;
  }

  private escapeHtml(value: string): string {
    return String(value || '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#039;');
  }

  private errorMessage(error: unknown, fallback: string): string {
    return error instanceof Error && error.message ? error.message : fallback;
  }
}
