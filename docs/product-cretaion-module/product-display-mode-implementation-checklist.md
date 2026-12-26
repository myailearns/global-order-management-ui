# Product Display Mode - Implementation Checklist

This checklist is the execution plan for implementing Product Display Mode across API, Admin UI, and Customer Web.

Related requirement:
- product-display-mode-requirment.md

## 1. Delivery Phases

### Phase 1 - Contract and Persistence
Goal:
- Add Group-level display configuration in API.

Deliverables:
- Group schema fields added.
- Group create/update/read APIs support new fields.
- Validation and migration complete.

### Phase 2 - Admin Configuration UX
Goal:
- Let merchant configure Product Display Mode safely from Group forms.

Deliverables:
- Mode selector in group flows.
- Primary attribute selector and default selection builder.
- Inline validations and preview hints.

### Phase 3 - Storefront Resolver and Listing
Goal:
- Render listing based on configured mode, with stock-aware visibility.

Deliverables:
- Resolver implemented in customer web.
- Group-only, primary-only, and all-variants listing behavior working.
- Safe default fallback and disabled options logic implemented.

### Phase 4 - QA and Rollout
Goal:
- Validate behavior end-to-end and release without regression.

Deliverables:
- Acceptance tests complete.
- Feature flag and migration verification complete.

## 2. Repository-wise Task Breakdown

## A) global-order-management-api

### A1. Data model updates
Target files:
- src/models/group.model.js

Tasks:
- Add `productDisplayMode` enum:
  - SHOW_ONLY_PRODUCT_GROUP
  - SHOW_ONLY_PRIMARY_PRODUCTS
  - SHOW_ALL_VARIANTS
- Add `primaryAttributeIds: [ObjectId/string]`
- Add `defaultSelection: [{ attributeId, valueId }]`
- Add `defaultVariantId` reference/ID
- Add schema defaults for backward compatibility:
  - mode -> SHOW_ALL_VARIANTS
  - primaryAttributeIds -> []
  - defaultSelection -> []
  - defaultVariantId -> null

### A2. Validation and service rules
Target files:
- src/services/group.service.js
- src/middlewares/requestValidation.js (if common validation helper is needed)

Tasks:
- Validate mode presence for create/update.
- For PRIMARY mode, enforce non-empty `primaryAttributeIds`.
- Validate all attribute IDs belong to the group attribute system.
- Validate default selection keys/values are valid for the selected group.
- Resolve and validate default variant mapping where required.

### A3. API route contract
Target files:
- src/routes/groups.routes.js
- src/controllers/group.controller.js (if contract mapping exists here)

Tasks:
- Accept and return new fields in group payloads.
- Keep response payload backward-compatible for existing clients.
- Add clear error messages for invalid mode/default/primary configuration.

### A4. Storefront API payload exposure
Target files:
- Storefront product/category endpoint source files (service/controller handling products-tab payloads)

Tasks:
- Include mode and references in storefront payload so customer web can resolve listing.
- Ensure ID-based fields are returned consistently.

### A5. Migration
Target files:
- scripts/* (new migration script)

Tasks:
- Backfill existing groups with default mode and empty refs.
- Produce migration report for invalid attribute reference data.

### A6. Tests
Target files:
- src/__tests__/*group* and storefront-related tests

Tasks:
- Add unit tests for mode validation rules.
- Add tests for default fallback behavior.
- Add tests ensuring legacy groups still behave as SHOW_ALL_VARIANTS.

## B) global-order-management-ui (Admin)

### B1. Service contract updates
Target files:
- src/app/features/product/groups/groups.service.ts

Tasks:
- Extend group payload interfaces with:
  - productDisplayMode
  - primaryAttributeIds
  - defaultSelection
  - defaultVariantId
- Map IDs only, not labels.

### B2. Quick create flow
Target files:
- src/app/features/product/groups/quick-create/quick-create-group.component.ts
- src/app/features/product/groups/quick-create/quick-create-group.component.html

Tasks:
- Add Product Display Mode selector.
- If GROUP mode:
  - show default attribute/value controls.
- If PRIMARY mode:
  - show multi-select primary attributes.
- If ALL_VARIANTS:
  - hide mode-specific controls.
- Add inline validation messages and disable submit on invalid config.

### B3. Wizard and guided creation flow
Target files:
- src/app/features/product/groups/wizard/create-group-wizard.component.ts
- src/app/features/product/groups/wizard/create-group-wizard.component.html
- src/app/features/product/groups/create-guided/create-group-guided.component.ts
- src/app/features/product/groups/create-guided/create-group-guided.component.html

Tasks:
- Mirror mode configuration UX in all group creation/edit flows.
- Add preview summary:
  - Group mode: one listing card
  - Primary mode: estimated primary card count
  - Variant mode: all variants shown

### B4. Group edit screen
Target files:
- src/app/features/product/groups/groups.component.ts
- src/app/features/product/groups/groups.component.html

Tasks:
- Display current Product Display Mode and configured refs.
- Allow updates with the same validations.

### B5. i18n
Target files:
- src/assets/i18n/en.json
- src/assets/i18n/te.json
- src/assets/i18n/hi.json

Tasks:
- Add labels/help/error strings for Product Display Mode and validation messages.

### B6. Tests
Target files:
- Group feature spec files

Tasks:
- Add form validation tests for each mode.
- Add payload mapping tests to ensure ID-based persistence.

## C) gom-customer-web (Storefront)

### C1. Products-tab model updates
Target files:
- src/app/core/products-tab/products-tab.models.ts

Tasks:
- Add group-level display config fields to payload models.
- Ensure typing supports multi-primary attributes and default selection refs.

### C2. Resolver logic
Target files:
- src/app/features/products/products-category-detail.component.ts
- optionally new helper file under src/app/features/products/ or src/app/core/products-tab/

Tasks:
- Implement resolver that converts raw rows into listing cards by mode:
  - SHOW_ONLY_PRODUCT_GROUP -> one card per group
  - SHOW_ONLY_PRIMARY_PRODUCTS -> one card per unique primary tuple
  - SHOW_ALL_VARIANTS -> one card per variant
- Apply stock-aware visibility:
  - hide card only when none of underlying variants are sellable
- Implement deterministic default fallback for GROUP mode:
  - defaultVariantId -> defaultSelection -> first sellable

### C3. Listing/template behavior
Target files:
- src/app/features/products/products-category-detail.component.html
- src/app/features/home/components/product-card-grid/product-card-grid.component.ts
- src/app/features/home/components/product-card-list/product-card-list.component.ts

Tasks:
- Ensure card interactions route/open with enough context to preselect variant.
- Show disabled options in detail where variant is unavailable.
- Prevent add-to-cart for unresolved/unavailable variant.

### C4. Product detail selection sync
Target files:
- src/app/features/product-detail/product-detail.component.ts
- src/app/features/product-detail/product-detail.component.html

Tasks:
- Accept preselected context from listing card mode.
- Keep fallback and availability consistent with listing resolver.

### C5. Tests
Target files:
- storefront/product feature spec files

Tasks:
- Add resolver tests for all three modes.
- Add stock visibility tests.
- Add default fallback tests.

## 3. Cross-Repo API Shape (Reference)

Group config shape:

{
  "productDisplayMode": "SHOW_ONLY_PRODUCT_GROUP | SHOW_ONLY_PRIMARY_PRODUCTS | SHOW_ALL_VARIANTS",
  "primaryAttributeIds": ["attrId1", "attrId2"],
  "defaultSelection": [
    { "attributeId": "attr_color", "valueId": "val_red" },
    { "attributeId": "attr_size", "valueId": "val_m" }
  ],
  "defaultVariantId": "variantIdOrNull"
}

## 4. Acceptance Checklist

- [ ] Existing groups show unchanged behavior after migration.
- [ ] GROUP mode shows one listing card and valid default/fallback resolution.
- [ ] PRIMARY mode supports multiple primary attributes.
- [ ] VARIANT mode preserves current all-variant listing.
- [ ] Listing card hidden only when all underlying variants are unavailable.
- [ ] Unavailable variant is never auto-added to cart.
- [ ] Admin saves ID-based refs only.
- [ ] All labels/messages are localized.

## 5. Suggested Sprint Split

Sprint 1:
- API model + validation + migration
- Admin mode config fields (quick create)

Sprint 2:
- Admin wizard/guided parity
- Customer web resolver + listing behavior

Sprint 3:
- Product detail availability polish
- Test hardening + rollout + monitoring
