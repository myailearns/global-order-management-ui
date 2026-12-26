import { matchesGlobalProductScope, matchesProductFilters, resolveProductDisplayVariants } from './product-display.resolver';

describe('resolveProductDisplayVariants', () => {
  const variants = [
    { id: 'red-s', convertedQuantity: 1, unitId: 'pc', optionSelections: [{ key: 'color', value: 'red' }, { key: 'size', value: 's' }] },
    { id: 'red-m', convertedQuantity: 1, unitId: 'pc', optionSelections: [{ key: 'color', value: 'red' }, { key: 'size', value: 'm' }] },
    { id: 'blue-s', convertedQuantity: 1, unitId: 'pc', optionSelections: [{ key: 'color', value: 'blue' }, { key: 'size', value: 's' }] },
  ];
  const allSellable = () => true;

  it('shows all variants by default and in all-variants mode', () => {
    expect(resolveProductDisplayVariants(variants, {}, allSellable)).toEqual(variants);
    expect(resolveProductDisplayVariants(variants, { productDisplayMode: 'SHOW_ALL_VARIANTS' }, allSellable)).toEqual(variants);
  });

  it('uses the group default and falls back to the closest sellable variant', () => {
    const group = { productDisplayMode: 'SHOW_ONLY_PRODUCT_GROUP' as const, defaultVariantId: 'red-s' };
    expect(resolveProductDisplayVariants(variants, group, allSellable).map((variant) => variant.id)).toEqual(['red-s']);
    expect(resolveProductDisplayVariants(variants, group, (variant) => variant.id !== 'red-s').map((variant) => variant.id)).toEqual(['red-m']);
    expect(resolveProductDisplayVariants(variants, group, () => false).map((variant) => variant.id)).toEqual(['red-s']);
  });

  it('uses the default attribute and measure when no variant id is configured', () => {
    const measured = [
      { id: 'small', convertedQuantity: 1, unitId: 'pc', optionSelections: [{ key: 'color', value: 'red' }] },
      { id: 'large', convertedQuantity: 2, unitId: 'pc', optionSelections: [{ key: 'color', value: 'red' }] },
    ];
    const group = {
      productDisplayMode: 'SHOW_ONLY_PRODUCT_GROUP' as const,
      defaultSelection: [{ attributeId: 'color', valueId: 'red' }],
      defaultMeasure: { convertedQuantity: 2 },
    };
    expect(resolveProductDisplayVariants(measured, group, allSellable).map((variant) => variant.id)).toEqual(['large']);
  });

  it('shows one sellable variant per primary combination', () => {
    const group = { productDisplayMode: 'SHOW_ONLY_PRIMARY_PRODUCTS' as const, primaryAttributeIds: ['color'] };
    const result = resolveProductDisplayVariants(variants, group, (variant) => variant.id !== 'red-s');
    expect(result.map((variant) => variant.id)).toEqual(['red-m', 'blue-s']);
    expect(resolveProductDisplayVariants(variants, { ...group, primaryAttributeIds: [] }, allSellable)).toEqual(variants);
  });

  it('matches selected variant and common attribute values together', () => {
    const group = { productAttributes: [{ key: 'fabric', label: 'Fabric', values: ['Cotton', 'Linen'] }] };
    const filters = { color: ['red', 'green'], fabric: ['Linen'] };
    expect(matchesProductFilters(variants[0], group, filters)).toBeTrue();
    expect(matchesProductFilters(variants[2], group, filters)).toBeFalse();
    expect(matchesProductFilters(variants[0], group, { fabric: ['Wool'] })).toBeFalse();
  });

  it('uses group axis values when a historical variant has no selection', () => {
    const group = { optionAxes: [{ key: 'size', values: ['s', 'm'] }] };
    expect(matchesProductFilters({ id: 'legacy' }, group, { size: ['m'] })).toBeTrue();
    expect(matchesProductFilters({ id: 'legacy' }, group, { size: ['l'] })).toBeFalse();
  });

  it('matches any selected category and product, but requires both scopes when specified', () => {
    const shirt = { _id: 'shirt', categoryId: 'clothing' };
    expect(matchesGlobalProductScope(shirt, ['clothing', 'jewellery'], ['shirt', 'ring'])).toBeTrue();
    expect(matchesGlobalProductScope(shirt, ['jewellery'], ['shirt'])).toBeFalse();
    expect(matchesGlobalProductScope(shirt, ['clothing'], ['ring'])).toBeFalse();
    expect(matchesGlobalProductScope(shirt, [], [])).toBeTrue();
  });
});