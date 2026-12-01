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

function buildSadXml(entry) {
  const assessed = assessEntry(entry);
  const e = { ...entry, items: assessed.items };
  const c = e.costs || {};
  e._valueDetails = ['externalFreight', 'internalFreight', 'insurance', 'otherCost']
    .reduce((s, k) => s + (c[k] || 0), 0) * e.exchangeRate - (c.deduction || 0) * e.exchangeRate;
  const items = e.items.map((it, i) => item(e, it, i + 1));
  const body = [...general(e), ...(LAYOUT.ITEMS_WRAPPER ? [el(LAYOUT.ITEMS_WRAPPER, items)] : items)].filter(Boolean);
  const xml = `<?xml version="1.0" encoding="UTF-8"?>\n${render({ tag: LAYOUT.ROOT, children: body })}\n`;
  return { xml, assessment: assessed };
}

module.exports = { buildSadXml, LAYOUT };
