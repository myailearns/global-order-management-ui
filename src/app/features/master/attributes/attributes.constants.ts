import { GomSelectOption } from '@gomlibs/ui';

export const ATTRIBUTE_DEFAULT_STATUS = 'ACTIVE' as const;

export const ATTRIBUTE_STATUS_OPTIONS: GomSelectOption[] = [
  { label: 'common.status.active', value: 'ACTIVE' },
  { label: 'common.status.inactive', value: 'INACTIVE' },
];

export const ATTRIBUTE_VALUE_MODE_OPTIONS: GomSelectOption[] = [
  { label: 'attributes.valueModes.MULTIPLE', value: 'MULTIPLE' },
  { label: 'attributes.valueModes.SINGLE', value: 'SINGLE' },
];

export const ATTRIBUTE_BEHAVIOR_FIELDS = [
  { key: 'useInVariantCreation', label: 'attributes.behavior.useInVariantCreation', hint: 'attributes.behavior.useInVariantCreationHint', short: 'attributes.behavior.short.variant' },
  { key: 'allowCustomerSelection', label: 'attributes.behavior.allowCustomerSelection', hint: 'attributes.behavior.allowCustomerSelectionHint', short: 'attributes.behavior.short.selection' },
  { key: 'displayOnProductDetails', label: 'attributes.behavior.displayOnProductDetails', hint: 'attributes.behavior.displayOnProductDetailsHint', short: 'attributes.behavior.short.display' },
  { key: 'useInFilterSearch', label: 'attributes.behavior.useInFilterSearch', hint: 'attributes.behavior.useInFilterSearchHint', short: 'attributes.behavior.short.filter' },
] as const;

export const ATTRIBUTE_UI_TEXT = {
  pageTitle: 'attributes.title',
  addLabel: 'attributes.add',
  searchPlaceholder: 'attributes.search',
  emptyMessage: 'attributes.empty',
  actionsLabel: 'common.labels.actions',
  viewAction: 'common.actions.view',
  editAction: 'common.actions.edit',
  deleteAction: 'common.actions.delete',
  close: 'common.actions.close',
  save: 'common.actions.save',
  create: 'common.actions.create',
  update: 'common.actions.update',
  statusLabel: 'attributes.labels.status',
  nameLabel: 'attributes.labels.name',
  allowedValuesLabel: 'attributes.labels.allowedValues',
  behaviorLabel: 'attributes.labels.behavior',
  valueModeLabel: 'attributes.labels.valueMode',
  behaviorSectionTitle: 'attributes.behavior.sectionTitle',
  behaviorSectionHint: 'attributes.behavior.sectionHint',
  deleteTitle: 'attributes.deleteConfirm.title',
  deleteMessage: 'attributes.deleteConfirm.message',
  formTitleCreate: 'attributes.form.titleCreate',
  formTitleEdit: 'attributes.form.titleEdit',
  successCreate: 'attributes.toast.successCreate',
  successUpdate: 'attributes.toast.successUpdate',
  successDelete: 'attributes.toast.successDelete',
  errorLoad: 'attributes.toast.errorLoad',
  errorSave: 'attributes.toast.errorSave',
  errorDelete: 'attributes.toast.errorDelete',
  validationName: 'attributes.validation.nameRequired',
  validationAllowedValues: 'attributes.validation.allowedValuesRequired',
  closeErrorBanner: 'common.messages.closeErrorBanner',
} as const;
