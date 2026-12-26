export interface DisplayVariant {
  _id?: string;
  id?: string;
  unitId?: string;
  convertedQuantity?: number;
  optionSelections?: Array<{ key: string; value: string }>;
}

export interface DisplayGroup {
  productDisplayMode?: 'SHOW_ONLY_PRODUCT_GROUP' | 'SHOW_ONLY_PRIMARY_PRODUCTS' | 'SHOW_ALL_VARIANTS';
  primaryAttributeIds?: string[];
  defaultSelection?: Array<{ attributeId: string; valueId: string }>;
  defaultMeasure?: { convertedQuantity: number } | null;
  defaultVariantId?: string | null;
  baseUnitId?: string;
  optionAxes?: Array<{ key: string; label?: string; values: string[] }>;
  productAttributes?: Array<{ key: string; label?: string; values: string[] }>;
}

export function matchesProductFilters(variant: DisplayVariant, group: DisplayGroup, filters: Record<string, string[]>): boolean {
  return Object.entries(filters).every(([key, values]) => {
    if (!values.length) return true;
    const selection = variant.optionSelections?.find((item) => item.key === key);
    if (selection) return values.includes(selection.value);
    const attribute = group.productAttributes?.find((item) => item.key === key)
      || group.optionAxes?.find((item) => item.key === key);
    return !!attribute?.values.some((value) => values.includes(value));
  });
}

export function resolveProductDisplayVariants<T extends DisplayVariant>(
  variants: T[], group: DisplayGroup, isSellable: (variant: T) => boolean,
): T[] {
  if (!variants.length) return [];

  if (group.productDisplayMode === 'SHOW_ONLY_PRODUCT_GROUP') {
    const defaults = group.defaultSelection || [];
    const candidates = variants.filter((variant) => defaults.every((entry) =>
      variant.optionSelections?.some((selection) => selection.key === entry.attributeId && selection.value === entry.valueId),
    ));
    const exactMeasure = group.defaultMeasure && candidates.find((variant) =>
      Math.abs(Number(variant.convertedQuantity) - group.defaultMeasure!.convertedQuantity) < 1e-6,
    );
    const baseCandidates = candidates.filter((variant) => variant.unitId === group.baseUnitId);
    const pool = baseCandidates.length ? baseCandidates : candidates;
    const byMeasure = [...pool].sort((left, right) => Number(left.convertedQuantity || 0) - Number(right.convertedQuantity || 0))[0];
    const seed = variants.find((variant) => String(variant._id || variant.id) === String(group.defaultVariantId || ''))
      || ((defaults.length || group.defaultMeasure) ? exactMeasure || byMeasure : null)
      || variants[0];
    if (isSellable(seed)) return [seed];

    const wanted = new Map([
      ...defaults.map((entry) => [entry.attributeId, entry.valueId] as [string, string]),
      ...(seed.optionSelections || []).map((entry) => [entry.key, entry.value] as [string, string]),
    ]);
    const score = (variant: T) => (variant.optionSelections || []).filter((entry) => wanted.get(entry.key) === entry.value).length;
    const distance = (variant: T) => Math.abs(Number(variant.convertedQuantity || 0) - Number(seed.convertedQuantity || 0));
    const replacement = variants.filter(isSellable).sort((left, right) =>
      score(right) - score(left) || distance(left) - distance(right)
      || Number(left.convertedQuantity || 0) - Number(right.convertedQuantity || 0),
    )[0];
    return [replacement || seed];
  }

  if (group.productDisplayMode === 'SHOW_ONLY_PRIMARY_PRODUCTS' && group.primaryAttributeIds?.length) {
    const buckets = new Map<string, T>();
    for (const variant of variants) {
      const selections = new Map((variant.optionSelections || []).map((entry) => [entry.key, entry.value]));
      const key = group.primaryAttributeIds.map((id) => `${id}=${selections.get(id) || ''}`).join('|');
      const current = buckets.get(key);
      if (!current || (!isSellable(current) && isSellable(variant))) buckets.set(key, variant);
    }
    return [...buckets.values()];
  }

  return variants;
}

export function matchesGlobalProductScope(
  group: { _id: string; categoryId?: string }, categoryIds: string[], productIds: string[],
): boolean {
  return (!categoryIds.length || categoryIds.includes(group.categoryId || ''))
    && (!productIds.length || productIds.includes(group._id));
}