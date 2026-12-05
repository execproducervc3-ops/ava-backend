// Two layouts: 'asycuda' (default, copied from a real ASYCUDA World export) and 'unctad' (below, from the published spec).
// Builds an ASYCUDA World SAD (detailed declaration) XML file for import into the
// ASYCUDA World client ("Import XML File"), following UNCTAD's published
// "Declaration (SAD) - XML Message Description".
//
// TO VERIFY against a real SVG export (UAT, 4.4.0):
//   - ROOT / ITEMS_WRAPPER element names (spec copies differ; SVG's export settles it)
//   - which optional tags SVG's IM4 model requires
//   - code values: office, package kinds, units, document codes
// Tags not supplied are left out: the spec says omitted optional tags are allowed,
// and extra exported-only tags are ignored on import.

const { assessEntry } = require('./greenlane-calc');

const LAYOUT = {
  ROOT: 'ASYCUDA',        // verify with SVG export
  ITEMS_WRAPPER: null,    // null = <Item> repeated directly under root; set 'Items' if SVG nests them
};

const esc = (v) => String(v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const num = (v, dp = 2) => (v === undefined || v === null || v === '' ? undefined : Number(v).toFixed(dp));

// el('Tag', value) or el('Tag', [children]); drops empty elements entirely.
function el(tag, content) {
  if (Array.isArray(content)) {
    const inner = content.filter(Boolean);
    return inner.length ? { tag, children: inner } : null;
  }
  if (content === undefined || content === null || content === '') return null;
  return { tag, text: String(content) };
}

function render(node, depth = 0) {
  const pad = '  '.repeat(depth);
  if (node.children) return `${pad}<${node.tag}>\n${node.children.map((c) => render(c, depth + 1)).join('\n')}\n${pad}</${node.tag}>`;
  return `${pad}<${node.tag}>${esc(node.text)}</${node.tag}>`;
}

const money = (tag, amount, currency) => el(tag, [el('Amount_foreign_currency', num(amount)), el('Currency_code', amount ? currency : undefined)]);

function general(e) {
  const t = e.transport || {};
  const c = e.costs || {};
  return [
    el('Identification', [
      el('Office_segment', [el('Customs_clearance_office_code', e.office.code), el('Customs_clearance_office_name', e.office.name)]),
      el('Type', [el('Type_of_declaration', e.type || 'IM'), el('General_procedure_code', e.generalProcedure || '4')]),
      el('Manifest_reference_number', e.manifestRef),
      el('Total_number_of_packages', e.totalPackages),
    ]),
    el('Traders', [
      el('Exporter', [el('Exporter_code', e.exporter?.code), el('Exporter_name', e.exporter?.name)]),
      el('Consignee', [el('Consignee_code', e.consignee?.code), el('Consignee_name', e.consignee?.name)]),
      el('Financial', [el('Financial_code', e.financial?.code), el('Financial_name', e.financial?.name)]),
    ]),
    el('Declarant', [
      el('Declarant_code', e.declarant?.code),
      el('Declarant_name', e.declarant?.name),
      el('Declarant_representative', e.declarant?.representative),
      el('Reference', [el('Number', e.declarant?.reference)]),
    ]),
    el('General_information', [
      el('Country', [
        el('Country_first_destination', e.countries?.firstDestination),
        el('Trading_country', e.countries?.trading),
        el('Export', [el('Export_country_code', e.countries?.export?.code), el('Export_country_name', e.countries?.export?.name)]),
        el('Destination', [el('Destination_country_code', e.countries?.destination?.code || 'VC'), el('Destination_country_name', e.countries?.destination?.name || 'Saint Vincent and the Grenadines')]),
      ]),
      el('Value_details', e._valueDetails ? num(e._valueDetails) : undefined),
      el('Comments_free_text', e.comments),
    ]),
    el('Transport', [
      el('Means_of_transport', [
        el('Departure_arrival_information', [el('Identity', t.arrivalIdentity), el('Nationality', t.arrivalNationality)]),
        el('Border_information', [el('Identity', t.borderIdentity), el('Nationality', t.borderNationality), el('Mode', t.borderMode)]),
        el('Inland_mode_of_transport', t.inlandMode),
      ]),
      el('Container_flag', t.container ? 'true' : 'false'),
      el('Delivery_terms', [el('Code', t.deliveryTerms), el('Place', t.deliveryPlace)]),
      el('Border_office', [el('Code', t.borderOfficeCode || e.office.code), el('Name', t.borderOfficeName || e.office.name)]),
      el('Place_of_loading', [el('Code', t.placeOfLoadingCode), el('Name', t.placeOfLoadingName), el('Country', t.placeOfLoadingCountry)]),
      el('Location_of_goods', t.locationOfGoods),
    ]),
    el('Financial', [el('Terms', [el('Code', e.paymentTerms)])]),
    el('Valuation', [
      el('Calculation_working_mode', e.calculationMode ?? '0'),
      el('Weight', [el('Gross_weight', num(e.items.reduce((s, i) => s + (i.grossKg || 0), 0), 3))]),
      el('Invoice', [el('Amount_foreign_currency', num(e.invoiceTotal)), el('Currency_code', e.currency)]),
      money('External_freight', c.externalFreight, e.currency),
      money('Internal_freight', c.internalFreight, e.currency),
      money('Insurance', c.insurance, e.currency),
      money('Other_cost', c.otherCost, e.currency),
      money('Deduction', c.deduction, e.currency),
    ]),
    el('Supplier_documents', e.supplier ? [el('Supplier_documents', [
      el('Invoice_supplier_name', e.supplier.name),
      el('Invoice_supplier_country', e.supplier.country),
      el('Invoice_supplier_city', e.supplier.city),
      el('Invoice_supplier_street', e.supplier.street),
    ])] : undefined),
  ];
}

const itemMoney = (tag, amt) => el(tag, [el('Amount_foreign_currency', num(amt || 0)), el('Currency_code', 'XCD')]);

function item(e, it, n) {
  const a = it.assessment;
  return el('Item', [
    el('Packages', [
      el('Number_of_packages', it.packages?.number),
      el('Marks1_of_packages', it.packages?.marks),
      el('Kind_of_packages_code', it.packages?.kind),
      el('Kind_of_packages_name', it.packages?.kindName),
    ]),
    el('Tariff', [
      el('Extended_customs_procedure', it.cpc || '4000'),
      el('National_customs_procedure', it.nationalProcedure || '000'),
      el('Harmonized_system', [el('Commodity_code', it.hs), el('Precision_1', it.hsPrecision)]),
      el('Supplementary_unit', it.supUnits ? [
        el('Supplementary_unit_code', it.supUnits.code),
        el('Supplementary_unit_quantity', num(it.supUnits.qty)),
      ] : undefined),
      el('Preference_code', it.preference),
      el('Valuation_method_code', it.valuationMethod || '1'),
    ]),
    el('Goods_description', [
      el('Country_of_origin_code', it.origin),
      el('Description_of_goods', it.description),
      el('Commercial_description', it.commercialDescription),
    ]),
    el('Previous_document', [el('Summary_declaration', it.billOfLading || e.billOfLading)]),
    el('Attached_documents', (it.documents || []).length ? (it.documents || []).map((d) => el('Attached_document', [
      el('Attached_document_code', d.code),
      el('Attached_document_name', d.name),
      el('Attached_document_reference', d.reference),
      el('Attached_document_date', d.date),
    ])) : undefined),
    el('Valuation_item', [
      el('Weight', [el('Gross_weight_itm', num(it.grossKg, 3)), el('Net_weight_itm', num(it.netKg, 3))]),
      el('Invoice', [el('Amount_foreign_currency', num(it.price)), el('Currency_code', e.currency)]),
      // Item cost lines in XCD, as ASYCUDA's valuation note shows them (box 44). The spec marks
      // these mandatory at item level, so zeros are written out too.
      itemMoney('External_freight', a.costsXCD.externalFreight),
      itemMoney('Internal_freight', a.costsXCD.internalFreight),
      itemMoney('Insurance', a.costsXCD.insurance),
      itemMoney('Other_cost', a.costsXCD.otherCost),
      itemMoney('Deduction', a.costsXCD.deduction),
      el('Rate_of_adjustment', it.adjustment ?? '1'),
    ]),
  ]);
}

// ---------------------------------------------------------------------------------------------
// ASYCUDA World export layout (default). Tag names, nesting and spelling copied from an ASYCUDA
// World SAD export (seen in a Broker Genius file, Dec 2026): Tarification/HScode, Gs_Invoice,
// item_external_freight, Weight_itm, and ASYCUDA's own misspellings (Suppplementary_unit_code,
// Rate_of_adjustement, Alpha_coeficient_of_apportionment, Deffered_payment_reference) are kept as is.
// Empty text fields are written <Tag><null/></Tag> and empty numbers <Tag/>, as ASYCUDA exports them.
// Checked against five real SVG exports (Dec 2026): same tags and order; Attached_documents first in the item;
// Precision_1 three digits; item cost lines filled (ASYCUDA shares them by invoice value); Mode_of_payment CASH or
// ACCOUNT PAYMENT (prepayment account, with Deffered_payment_reference).
const NULL = { tag: 'null', empty: true };
const S = (tag, v) => (v === undefined || v === null || v === '' ? { tag, children: [NULL] } : { tag, text: String(v) });
const N = (tag, v, dp) => (v === undefined || v === null || v === '' || Number.isNaN(Number(v)) ? { tag, empty: true } : { tag, text: dp === undefined ? String(v) : Number(v).toFixed(dp) });
const G = (tag, children) => ({ tag, children: children.filter(Boolean) });
function renderA(node, depth = 0) {
  const pad = '  '.repeat(depth);
  if (node.empty) return `${pad}<${node.tag}/>`;
  if (node.children) return node.children.length ? `${pad}<${node.tag}>\n${node.children.map((c) => renderA(c, depth + 1)).join('\n')}\n${pad}</${node.tag}>` : `${pad}<${node.tag}/>`;
  return `${pad}<${node.tag}>${esc(node.text)}</${node.tag}>`;
}
const r2 = (x) => Math.round((Number(x) + Number.EPSILON) * 100) / 100;
const CUR_NAMES = { USD: 'US Dollar', XCD: 'Eastern Caribbean Dollar', GBP: 'Pound Sterling', EUR: 'Euro', CAD: 'Canadian Dollar', TTD: 'Trinidad and Tobago Dollar', BBD: 'Barbados Dollar', JMD: 'Jamaican Dollar', CNY: 'Yuan Renminbi' };
// money segment: amount in national currency (EC$), in the invoice currency, code, name, rate
function moneyA(tag, foreign, e, national, cur) {
  // cur: the cost's own currency and rate, where it isn't the invoice's (freight in US$, insurance in EC$)
  const code = (cur && cur.code) || e.currency, rate = (cur && cur.rate) || Number(e.exchangeRate) || 0, f = Number(foreign) || 0;
  const nat = national !== undefined ? Number(national) || 0 : r2(f * rate);
  // a cost line with nothing on it is written the way ASYCUDA exports it: no currency, rate 0
  if (!nat && !f && !/Invoice/.test(tag)) return G(tag, [N('Amount_national_currency', 0, 2), N('Amount_foreign_currency', 0, 2), S('Currency_code'), S('Currency_name', 'No foreign currency'), N('Currency_rate', 0)]);
  return G(tag, [N('Amount_national_currency', nat, 2), N('Amount_foreign_currency', national !== undefined && rate ? r2(nat / rate) : f, 2),
    S('Currency_code', code), S('Currency_name', code === 'XCD' ? 'No foreign currency' : CUR_NAMES[code]), N('Currency_rate', rate || undefined)]);
}
const curOf = (c, k) => (c && c.currency && c.rate && c.rate[k] ? { code: c.currency[k], rate: c.rate[k] } : undefined);
const taxLine = () => G('Taxation_line', [S('Duty_tax_code'), N('Duty_tax_Base'), N('Duty_tax_rate'), N('Duty_tax_amount'), S('Duty_tax_MP'), S('Duty_tax_Type_of_calculation')]);

function generalA(e) {
  const t = e.transport || {}, c = e.costs || {}, rate = Number(e.exchangeRate) || 0;
  const gross = r2(e.items.reduce((s, i) => s + (i.grossKg || 0), 0));
  const costsF = ['externalFreight', 'internalFreight', 'insurance', 'otherCost'].reduce((s, k) => s + (c[k] || 0), 0) - (c.deduction || 0);
  // header totals in EC$ are the sum of the items' own (each cost already at its own currency's rate): freight in US$ on a
  // TT$ invoice with insurance in EC$ (a real entry, Dec 2026) can't be turned into EC$ at the invoice's rate
  const assessed = e.items.length && e.items.every(i => i.assessment && i.assessment.costsXCD && i.assessment.customsValue !== undefined);
  const costX = assessed ? r2(e.items.reduce((s, i) => { const k = i.assessment.costsXCD; return s + (k.externalFreight || 0) + (k.internalFreight || 0) + (k.insurance || 0) + (k.otherCost || 0) - (k.deduction || 0); }, 0)) : (rate ? r2(costsF * rate) : undefined);
  const cifX = assessed ? r2(e.items.reduce((s, i) => s + (i.assessment.customsValue || 0), 0)) : (rate ? r2((e.invoiceTotal + costsF) * rate) : undefined);
  const nItems = e.items.length;
  return [
    G('Export_release', [N('Date_of_exit'), N('Time_of_exit'), S('Actual_office_of_exit_code'), S('Actual_office_of_exit_name'), S('Exit_reference'), S('Comments')]),
    G('Assessment_notice', [S('Registration_year'), S('Assessment_year'), N('Total_item_taxes'), S('Statement_number'), N('Statement_date'), S('Statement_serial'), G('Items_taxes', Array.from({ length: 14 }, () => G('Item_tax', [S('Tax_code'), S('Tax_description'), N('Tax_amount'), S('Tax_mop')]))), N('Global_taxes')]),
    G('Property', [
      S('Sad_flow'),
      G('Forms', [N('Number_of_the_form', 1), N('Total_number_of_forms', 1 + Math.ceil(Math.max(0, nItems - 1) / 3))]),
      G('Nbers', [N('Number_of_loading_lists'), N('Total_number_of_items', nItems), N('Total_number_of_packages', e.totalPackages)]),
      S('Place_of_declaration'), N('Date_of_declaration'), N('Selected_page', 1),
    ]),
    G('Identification', [
      G('Office_segment', [S('Customs_clearance_office_code', e.office.code), S('Customs_Clearance_office_name', e.office.name)]),
      G('Type', [S('Type_of_declaration', e.type || 'IM'), S('Declaration_gen_procedure_code', e.generalProcedure || '4'), S('Type_of_transit_document')]),
      S('Manifest_reference_number', e.manifestRef),
      G('Registration', [S('Serial_number'), N('Number'), N('Date')]),
      G('Assessment', [S('Serial_number'), N('Number'), N('Date')]),
      G('receipt', [S('Serial_number'), N('Number'), N('Date')]),
    ]),
    G('Traders', [
      G('Exporter', [S('Exporter_code', e.exporter?.code), S('Exporter_name', e.exporter?.name)]),
      G('Consignee', [S('Consignee_code', e.consignee?.code), S('Consignee_name', e.consignee?.name)]),
      G('Financial', [S('Financial_code', e.financial?.code ?? e.consignee?.code), S('Financial_name', e.financial?.name ?? e.consignee?.name)]),
    ]),
    // no Declarant segment: real SVG exports leave it out (ASYCUDA takes the declarant from the broker's own login)
    G('General_information', [
      G('Country', [
        S('Country_first_destination', e.countries?.firstDestination), S('Trading_country', e.countries?.trading),
        G('Export', [S('Export_country_code', e.countries?.export?.code), S('Export_country_name', e.countries?.export?.name), S('Export_country_region')]),
        G('Destination', [S('Destination_country_code', e.countries?.destination?.code || 'VC'), S('Destination_country_name', e.countries?.destination?.name || 'Saint Vincent and the Grenadines'), S('Destination_country_region')]),
        S('Country_of_origin_name'),
      ]),
      N('Value_details', costX, 2), S('CAP'), S('Additional_information'), S('Comments_free_text', e.comments),
    ]),
    G('Transport', [
      G('Means_of_transport', [
        G('Departure_arrival_information', [S('Identity', t.arrivalIdentity), S('Nationality', t.arrivalNationality)]),
        G('Border_information', [S('Identity', t.borderIdentity), S('Nationality', t.borderNationality), S('Mode', t.borderMode)]),
        S('Inland_mode_of_transport', t.inlandMode),
      ]),
      S('Container_flag', t.container ? 'true' : 'false'),
      G('Delivery_terms', [S('Code', t.deliveryTerms), S('Place', t.deliveryPlace), S('Situation')]),
      G('Border_office', [S('Code', t.borderOfficeCode || e.office.code), S('Name', t.borderOfficeName || e.office.name)]),
      G('Place_of_loading', [S('Code', t.placeOfLoadingCode), S('Name', t.placeOfLoadingName), S('Country', t.placeOfLoadingCountry)]),
      S('Location_of_goods', t.locationOfGoods),
    ]),
    G('Financial', [
      G('Financial_transaction', [S('code1'), S('code2')]),
      G('Bank', [N('Code'), N('Name'), S('Branch'), S('Reference')]),
      G('Terms', [N('Code', e.paymentTerms), N('Description')]),
      N('Total_invoice'), S('Deffered_payment_reference', e.modeOfPayment === 'ACCOUNT PAYMENT' ? e.deferredRef : undefined), S('Mode_of_payment', e.modeOfPayment || 'CASH'),
      G('Amounts', [N('Total_manual_taxes'), N('Global_taxes'), N('Totals_taxes')]),
      G('Guarantee', [S('Name'), N('Amount'), N('Date'), G('Excluded_country', [S('Code'), S('Name')])]),
    ]),
    G('Warehouse', [S('Identification', e.warehouse), N('Delay')]),
    G('Transit', [G('Principal', [S('Code'), S('Name'), S('Representative')]), G('Signature', [S('Place'), N('Date')]),
      G('Destination', [S('Office'), S('Country')]), G('Seals', [N('Number'), S('Identity')]), N('Result_of_control'), N('Time_limit'), S('Officer_name')]),
    G('Valuation', [
      N('Calculation_working_mode', e.calculationMode ?? '0'),
      G('Weight', [N('Gross_weight', gross, 2)]),
      N('Total_cost', costX, 2),
      N('Total_CIF', cifX, 2),
      moneyA('Gs_Invoice', e.invoiceTotal, e),
      ...['externalFreight', 'internalFreight', 'insurance', 'otherCost', 'deduction'].map((k) => moneyA({ externalFreight: 'Gs_external_freight', internalFreight: 'Gs_internal_freight', insurance: 'Gs_insurance', otherCost: 'Gs_other_cost', deduction: 'Gs_deduction' }[k], c[k], e, undefined, curOf(c, k))),
      G('Total', [N('Total_invoice', e.invoiceTotal, 2), N('Total_weight', gross, 2)]),
    ]),
  ];
}

function itemA(e, it) {
  const a = it.assessment || {}, k = a.costsXCD || {}, rate = Number(e.exchangeRate) || 0;
  const su = it.supUnitsList || (it.supUnits ? [it.supUnits] : []);
  return G('Item', [
    // as on real SVG exports: each attached document is its own <Attached_documents> group, first in the item
    ...(it.documents || []).map((d) => G('Attached_documents', [S('Attached_document_code', d.code), S('Attached_document_name', d.name), S('Attached_document_reference', d.reference), S('Attached_document_date', d.date)])),
    G('Packages', [N('Number_of_packages', it.packages?.number ?? 0), S('Marks1_of_packages', it.packages?.marks), S('Marks2_of_packages', it.packages?.marks2),
      S('Kind_of_packages_code', it.packages?.kind), S('Kind_of_packages_name', it.packages?.kindName)]),
    G('IncoTerms', [S('Code', (e.transport || {}).deliveryTerms), S('Place')]),   // each item carries the delivery terms, as on real SVG exports
    G('Tarification', [
      S('Tarification_data'),
      G('HScode', [S('Commodity_code', it.hs), S('Precision_1', it.hsPrecision), S('Precision_2'), S('Precision_3'), S('Precision_4')]),
      S('Preference_code', it.preference),
      S('Extended_customs_procedure', it.cpc || '4000'), S('National_customs_procedure', it.nationalProcedure || '000'),
      G('Quota', [S('QuotaCode')]),
      ...[0, 1, 2].map((r) => G('Supplementary_unit', [N('Supplementary_unit_rank', r + 1), S('Suppplementary_unit_code', su[r]?.code),
        S('Suppplementary_unit_name', su[r] ? ({ NMB: 'Number', KGM: 'Kilogram', LTR: 'Litre (1 dm3)', MTR: 'Metre', MTK: 'Square metre', AGE: 'Vehicle age (years)' }[su[r].code] || su[r].code) : undefined),
        N('Suppplementary_unit_quantity', su[r]?.qty)])),
      S('Valuation_method_code', it.valuationMethod), S('A.I._code'),
    ]),
    G('Goods_description', [S('Country_of_origin_code', it.origin), S('Country_of_origin_region'), S('Description_of_goods', it.description), S('Commercial_Description', it.commercialDescription)]),
    // Previous document: the manifest/BOL (Summary_declaration); on a WH4 removal, also the IM7 it draws from
    // (Previous_document_reference) and the bonded warehouse (Previous_warehouse_code).
    G('Previous_doc', [S('Summary_declaration', it.billOfLading || e.billOfLading), S('Summary_declaration_sl'), S('Previous_document_reference', it.previousDoc || e.previousDoc), S('Previous_warehouse_code', it.previousWarehouse || e.previousWarehouse)]),
    S('Licence_number', it.licence), N('Amount_deducted_from_licence'), N('Quantity_deducted_from_licence'),
    S('Free_text_1', it.freeText1), S('Free_text_2', it.freeText2),
    G('Taxation', [N('Item_taxes_amount'), N('Item_taxes_guaranted_amount'), S('Item_taxes_mode_of_payment'), N('Counter_of_normal_mode_of_payment'), N('Displayed_item_taxes_amount'), ...Array.from({ length: 8 }, taxLine)]),
    G('Valuation_item', [
      G('Weight_itm', [N('Gross_weight_itm', it.grossKg ?? 0, 2), N('Net_weight_itm', it.netKg ?? 0, 2)]),
      N('Total_cost_itm', r2((k.externalFreight || 0) + (k.internalFreight || 0) + (k.insurance || 0) + (k.otherCost || 0) - (k.deduction || 0)), 2),
      N('Total_CIF_itm', a.customsValue, 2), N('Rate_of_adjustement', it.adjustment ?? 1), N('Statistical_value', a.customsValue, 2),
      N('Alpha_coeficient_of_apportionment', (e.shareTotal || e.invoiceTotal) ? Number(((it.shareBase ?? it.price) / (e.shareTotal || e.invoiceTotal)).toFixed(14)) : undefined),   // full precision, as ASYCUDA writes it
      moneyA('Item_Invoice', it.price, e),
      moneyA('item_external_freight', undefined, e, k.externalFreight || 0, curOf(e.costs, 'externalFreight')),
      moneyA('item_internal_freight', undefined, e, k.internalFreight || 0, curOf(e.costs, 'internalFreight')),
      moneyA('item_insurance', undefined, e, k.insurance || 0, curOf(e.costs, 'insurance')),
      moneyA('item_other_cost', undefined, e, k.otherCost || 0, curOf(e.costs, 'otherCost')),
      moneyA('item_deduction', undefined, e, k.deduction || 0, curOf(e.costs, 'deduction')),
      G('Market_valuer', [N('Rate'), S('Currency_code'), N('Currency_amount'), S('Basis_description'), N('Basis_amount')]),
    ]),
  ]);
}

// The vehicle list at the end of the entry, one <Vehicle> per vehicle line, as real SVG entries carry it
// (chassis, engine, year, make/model, colour, used, fuel, seats, doors, steering). Empty when there are no vehicles.
function vehicleListA(e) {
  const V = e.items.map((it, i) => ({ v: it.vehicle, n: i + 1 })).filter(x => x.v);
  if (!V.length) return { tag: 'Vehicle_List', empty: true };
  const fuelCode = (v) => v.fuelCode || ({ gasoline: 'G', petrol: 'G', diesel: 'D', hybrid: 'H', electric: 'E' }[String(v.fuel || '').toLowerCase()]);
  const fuelName = (v) => v.fuelName || ({ G: 'GASOLINE', D: 'DIESEL', H: 'HYBRID', E: 'ELECTRIC' }[fuelCode(v)]);
  return G('Vehicle_List', V.map(({ v, n }) => G('Vehicle', [N('Item_number', n), S('Vin_number', v.vin), S('Chassis_number', v.chassis), S('Engine_number', v.engineNo),
    N('Engine_displacement', v.cc), N('Curb_weight', v.curbKg), N('Odometer_reading', v.odometer), N('Manufacture_year', v.year), S('Color', v.colour), S('Used_flag', v.used === false ? 'false' : 'true'),
    N('Seating_capacity', v.seats), N('Doors_number', v.doors), S('Tyre_size'), S('Make_code', v.make && String(v.make).toUpperCase().slice(0, 17)), S('Make_name', v.make && String(v.make).toUpperCase()),
    S('Model_code', v.model && String(v.model).toUpperCase().slice(0, 17)), S('Model_name', v.model && String(v.model).toUpperCase()),
    S('Seating_position_code', v.steering), S('Seating_position_name', { RHD: 'RIGHT HAND DRIVE', LHD: 'LEFT HAND DRIVE' }[v.steering]), S('Fuel_code', fuelCode(v)), S('Fuel_name', fuelName(v)),
    S('Import_license_number'), S('Concesionary_flag', 'false')])));
}
function buildSadXml(entry, layout) {
  const assessed = assessEntry(entry);
  const e = { ...entry, items: assessed.items };
  const c = e.costs || {};
  if ((layout || entry.xmlLayout || 'asycuda') === 'asycuda') {
    const body = [...generalA(e), ...e.items.map((it) => itemA(e, it)), vehicleListA(e)];
    return { xml: `<?xml version="1.0" encoding="UTF-8" standalone="no"?>\n${renderA({ tag: 'ASYCUDA', children: body })}\n`, assessment: assessed, layout: 'asycuda' };
  }
  const rk = (k) => (c.rate && c.rate[k]) || e.exchangeRate;
  e._valueDetails = ['externalFreight', 'internalFreight', 'insurance', 'otherCost']
    .reduce((s, k) => s + (c[k] || 0) * rk(k), 0) - (c.deduction || 0) * rk('deduction');
  const items = e.items.map((it, i) => item(e, it, i + 1));
  const body = [...general(e), ...(LAYOUT.ITEMS_WRAPPER ? [el(LAYOUT.ITEMS_WRAPPER, items)] : items)].filter(Boolean);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${render({ tag: LAYOUT.ROOT, children: body })}\n`;
  return { xml, assessment: assessed, layout: 'unctad' };
}

module.exports = { buildSadXml, LAYOUT };
