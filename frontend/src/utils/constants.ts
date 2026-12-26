// frontend/src/utils/constants.ts
import { MasterConfig, MasterType } from '../types';

export const MASTER_CONFIGS: Record<MasterType, MasterConfig> = {
  'Material Master': {
    baseColumns: [
      'Product Number',
      'Product Description',
      'Product Type',
      'Product Group',
      'Plant',
      'Sales Organization',
      'Distribution Channel'
    ],
    ruleKeys: [
      'Product Type',
      'Product Group',
      'Plant',
      'Sales Organization',
      'Distribution Channel'
    ],
    primaryKey: 'Product Number',
    xmlTemplateFile: 'Source data for Product.xml',
    badgeColor: 'text-emerald-700 border-emerald-300 bg-emerald-50',
    badgeBg: 'bg-emerald-600'
  },
  'Vendor Master': {
    baseColumns: [
      'Vendor Code',
      'BP Grouping',
      'Account Group',
      'BP Type',
      'Purchasing Organization',
      'Company Code'
    ],
    ruleKeys: [
      'BP Grouping',
      'Account Group',
      'BP Type',
      'Purchasing Organization',
      'Company Code'
    ],
    primaryKey: 'Vendor Code',
    xmlTemplateFile: 'Source data for Supplier.xml',
    badgeColor: 'text-indigo-700 border-indigo-300 bg-indigo-50',
    badgeBg: 'bg-indigo-600'
  },
  'BOM Master': {
    baseColumns: [
      'Material Number',
      'Plant',
      'BOM Usage',
      'Alternative BOM',
      'BOM Item Number',
      'Item Category',
      'BOM Component',
      'Component Quantity'
    ],
    ruleKeys: ['Plant', 'BOM Usage'],
    primaryKey: 'Material Number',
    xmlTemplateFile: 'Source data for Material BOM.xml',
    badgeColor: 'text-orange-700 border-orange-300 bg-orange-50',
    badgeBg: 'bg-orange-600'
  },
  'Routing Master': {
    baseColumns: [
      'Key for Task List Group',
      'Group Counter',
      'Material Number',
      'Routing Plant',
      'Usage',
      'Status',
      'Operation/Activity Number',
      'Work Center',
      'Control Key',
      'Operation Description',
      'Base Quantity'
    ],
    ruleKeys: ['Routing Plant', 'Usage'],
    primaryKey: 'Key for Task List Group',
    xmlTemplateFile: 'Source data for Routing.xml',
    badgeColor: 'text-teal-700 border-teal-300 bg-teal-50',
    badgeBg: 'bg-teal-600'
  },
  'Production Version': {
    baseColumns: [
      'Material Number',
      'Plant',
      'Production Version',
      'Short Text for Production Version',
      'Valid-From Date of Production Version',
      'Valid-To Date of Production Version',
      'Task List Type',
      'Key for Task List Group',
      'Group Counter',
      'Alternative BOM',
      'BOM Usage'
    ],
    ruleKeys: ['Plant'],
    primaryKey: 'Material Number',
    xmlTemplateFile: 'Source data for Production version.xml',
    badgeColor: 'text-rose-700 border-rose-300 bg-rose-50',
    badgeBg: 'bg-rose-600'
  },
  'Customer Master': {
    baseColumns: [
      'Customer Number',
      'Customer Name',
      'BP Grouping',
      'Customer Account Group',
      'BP Type',
      'Company Code',
      'Sales Organization',
      'Distribution Channel',
      'Division'
    ],
    ruleKeys: [
      'BP Grouping',
      'Customer Account Group',
      'BP Type',
      'Company Code',
      'Sales Organization',
      'Distribution Channel',
      'Division'
    ],
    primaryKey: 'Customer Number',
    xmlTemplateFile: 'Source data for Customer.xml',
    badgeColor: 'text-amber-700 border-amber-300 bg-amber-50',
    badgeBg: 'bg-amber-600'
  }
};

export const MAPPING_OPTIONS = [
  'Blank (Default)',
  'Keep Blank',
  'Fixed Values',
  'Based on Fixed Rules',
  'Based on User Input'
] as const;
