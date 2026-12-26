# Product Display Mode Requirement (Storefront Presentation)

## 1. Objective
Define a product-group level configuration that controls how products are shown in storefront listing, without changing SKU generation, stock records, or pricing logic.

This feature is required to avoid duplicate-looking listings when a group has many sellable variants created from attribute combinations.

## 2. Problem Statement
Current storefront listing is variant-first.

For one group (example: T-Shirt), each sellable variant combination appears as a separate card.

Example combinations:
- Color: Red, Green, Blue
- Size: S, M, L
- Fit: Regular, Slim

Result: listing shows many cards for the same product family, which creates browsing noise.

## 3. Scope
In Scope:
- Product-group level display configuration
- Storefront listing behavior for three display modes
- Default variant selection behavior
- Multi-primary-attribute listing behavior
- Stock-aware visibility behavior
- Validation and fallback behavior

Out of Scope:
- SKU generation logic
- Variant stock computation logic
- Pricing formula engine
- Inventory write paths

## 4. Terminology
- Group: Product family entity (for example, T-Shirt)
- Variant: Sellable item (specific attribute combination)
- Display Mode: Storefront presentation mode for listing
- Primary Attributes: Configured attributes used to create listing cards in PRIMARY mode
- Default Selection: Configured attribute/value mapping used for initial variant selection in GROUP mode

## 5. Configuration Name
Use the name:

Product Display Mode

Do not use "Showing Method".

## 6. Display Modes
### 6.1 SHOW_ONLY_PRODUCT_GROUP
Listing behavior:
- Show one card per group.

Detail behavior:
- Open product detail and show all attribute selectors.
- Customer selects required combination before add-to-cart.

Default behavior:
- Use configured default selection or defaultVariantId to preselect a variant.
- If configured default variant is unavailable, apply fallback resolution (see section 9).

### 6.2 SHOW_ONLY_PRIMARY_PRODUCTS
Listing behavior:
- Show one card per unique combination of configured primary attributes.
- Must support multiple primary attributes, not only one.

Example:
- Primary attributes: Color, Fabric
- Cards: Red-Cotton, Red-Polyester, Green-Cotton, Green-Polyester

Detail behavior:
- Open detail with the primary combination preselected.
- Remaining non-primary attributes selectable in detail.

### 6.3 SHOW_ALL_VARIANTS
Listing behavior:
- Show all sellable variants as cards.
- This matches current behavior.

## 7. Data Model Requirement (Group Level)
Add fields to Group configuration:
- productDisplayMode: enum
  - SHOW_ONLY_PRODUCT_GROUP
  - SHOW_ONLY_PRIMARY_PRODUCTS
  - SHOW_ALL_VARIANTS
- primaryAttributeIds: string[]
- defaultSelection: Array<{ attributeId: string; valueId: string }>
- defaultVariantId: string | null

Storage Rules:
- Store only IDs (attributeId, valueId, variantId).
- Do not store names/labels for resolving behavior.

## 8. Validation Rules
### 8.1 Common
- productDisplayMode is mandatory.
- Referenced attribute IDs must belong to the group attribute configuration.
- Referenced value IDs must belong to the referenced attribute.

### 8.2 SHOW_ONLY_PRODUCT_GROUP
- Default selection is optional but recommended.
- If defaultSelection is provided, it must resolve to at least one valid variant.
- If defaultVariantId is provided, it must belong to the same group.

### 8.3 SHOW_ONLY_PRIMARY_PRODUCTS
- primaryAttributeIds is mandatory and must be non-empty.
- Duplicate attribute IDs are not allowed.
- Primary combinations generated from variants must be valid and deduplicated.

### 8.4 SHOW_ALL_VARIANTS
- primaryAttributeIds and defaultSelection can be empty.

## 9. Stock and Availability Rules
Core principle:
- Hide a listing card only when none of its underlying variants are sellable.

Implications:
- If a card has at least one sellable underlying variant, show the card.
- In detail view, show unavailable options as disabled (not hidden), where applicable.

## 10. Default Resolution Rules (GROUP Mode)
When listing/detail requires an initial selected variant:
1. Try defaultVariantId if present and sellable.
2. Else try variant resolved from defaultSelection and sellable.
3. Else choose deterministic fallback: first sellable variant by stable order.
4. If no sellable variant exists, card should not be shown.

Forbidden behavior:
- System must never silently add unavailable variant to cart.

## 11. Storefront Resolver Requirements
A resolver must convert group + variants into listing cards by mode:

Input:
- group
- variants
- productDisplayMode
- primaryAttributeIds
- defaultSelection
- defaultVariantId

Output:
- listing cards with selected seed variant and underlying variant pool

Mode logic:
- SHOW_ONLY_PRODUCT_GROUP: one card per group
- SHOW_ONLY_PRIMARY_PRODUCTS: one card per unique primary tuple
- SHOW_ALL_VARIANTS: one card per variant

Then apply stock rule from section 9.

## 12. UX Requirements (Admin)
On group create/edit screens:
- Add Product Display Mode selector.
- If SHOW_ONLY_PRODUCT_GROUP:
  - show default selection builder
  - allow selecting default attribute and value pairs
  - show resolved default preview
- If SHOW_ONLY_PRIMARY_PRODUCTS:
  - show multi-select primary attributes
  - show preview of generated primary cards count
- If SHOW_ALL_VARIANTS:
  - hide primary/default configuration sections

Validation UX:
- Inline validation before save.
- Clear error messages for invalid references and unresolved defaults.

## 13. API Contract Requirements
Group create/update/read payloads must include:
- productDisplayMode
- primaryAttributeIds
- defaultSelection
- defaultVariantId

Storefront category/listing APIs must expose enough fields to apply resolver deterministically.

## 14. Backward Compatibility and Migration
Migration for existing groups:
- productDisplayMode = SHOW_ALL_VARIANTS
- primaryAttributeIds = []
- defaultSelection = []
- defaultVariantId = null

Outcome:
- No behavior change for existing data until merchants configure new modes.

## 15. Non-Functional Requirements
- Resolver must be deterministic across requests.
- ID-based references must survive label/name changes.
- Listing response must remain performant for large variant sets.
- Add telemetry counters:
  - cards generated per mode
  - cards hidden due to no sellable variants
  - default resolution fallback usage

## 16. Acceptance Criteria
1. Merchant can configure Product Display Mode per group.
2. GROUP mode shows one card per group and supports default selection.
3. PRIMARY mode supports multiple primary attributes.
4. VARIANT mode preserves current all-variant listing.
5. Card visibility obeys: show if at least one underlying variant is sellable.
6. Unavailable variants are never auto-added to cart.
7. Existing groups remain unchanged after migration.
8. Configuration stores IDs only, not attribute names.

## 17. Example Configurations
### 17.1 Group Mode
{
  "productDisplayMode": "SHOW_ONLY_PRODUCT_GROUP",
  "primaryAttributeIds": [],
  "defaultSelection": [
    { "attributeId": "attr_color", "valueId": "val_red" },
    { "attributeId": "attr_size", "valueId": "val_m" }
  ],
  "defaultVariantId": null
}

### 17.2 Primary Mode
{
  "productDisplayMode": "SHOW_ONLY_PRIMARY_PRODUCTS",
  "primaryAttributeIds": ["attr_color", "attr_fabric"],
  "defaultSelection": [],
  "defaultVariantId": null
}

### 17.3 Variant Mode
{
  "productDisplayMode": "SHOW_ALL_VARIANTS",
  "primaryAttributeIds": [],
  "defaultSelection": [],
  "defaultVariantId": null
}

## 18. Implementation Order (Recommended)
1. Data model and API contract updates
2. Admin configuration UX and validations
3. Storefront resolver and listing changes
4. Migration script and rollout guard
5. QA against acceptance criteria
