// The checkout/return transaction bodies, extracted verbatim out of routes/pos.js so the new
// accountant-facing sales-invoice/sales-return routes (routes/salesInvoices.js,
// routes/salesReturns.js) can reuse the exact same ZATCA QR / numbering / COGS / journal-posting
// logic instead of duplicating it in a second invoice table — pos.js's own `/checkout` and
// `/invoices/:id/return` routes now just call these with their existing request shape, so the
// till-facing behavior is byte-for-byte unchanged. Only two things were added while extracting:
// an optional `sourceOrderId` (links an invoice back to the sales order it was generated from)
// and an optional `dueDate`/`reason` — both new, additive pos_invoices columns (migration 034)
// that stay NULL for every existing call site.
const { postJournalEntry } = require('./accounting');
const { getAccountByCode, issueStock, receiveStock } = require('./inventory');
const { computeBusinessDate } = require('./businessDay');
const { dueDateFromTerms } = require('./docNumbering');
const { itemFactorToStock, deductFromBatch, pickFefoBatch } = require('./units');
const { resolvePrice, checkBelowCost } = require('./priceLists');
const { assertAvailableForSale, consumeReservationForSale } = require('./stockReservations');
const { getSellableSerial, markSerialSold, markSerialReturned } = require('./serials');
const { prepareForCart, bestPromotionForLine } = require('./promotions');
const { computeInvoiceCommission, computeAndAccrueStaffCommissions } = require('./commissions');
const { issueVoucherFromReturn } = require('./deposits');
const { round2 } = require('./money');
const { getPermissionCap } = require('../middleware/auth');
const { ApiError } = require('../middleware/asyncHandler');

function toTLV(tag, value) {
  const valBytes = Buffer.from(String(value), 'utf8');
  return Buffer.concat([Buffer.from([tag, valBytes.length]), valBytes]);
}
function buildZatcaQR(sellerName, vatNumber, isoTimestamp, total, vatAmount) {
  const buf = Buffer.concat([
    toTLV(1, sellerName || '-'),
    toTLV(2, vatNumber || '-'),
    toTLV(3, isoTimestamp),
    toTLV(4, total.toFixed(2)),
    toTLV(5, vatAmount.toFixed(2)),
  ]);
  return buf.toString('base64');
}

/** متطلبات الفاتورة الضريبية المتكاملة على العميل — مشتركة مع فاتورة الإقامة (services/hotelFolio.js). */
function assertFullTaxInvoiceCustomer(customerEntity) {
  if (!customerEntity) throw new ApiError(400, 'الفاتورة الضريبية المتكاملة تتطلب اختيار عميل');
  const custVat = customerEntity.extra?.vatNumber;
  const custAddr = customerEntity.extra?.address;
  if (!custVat) throw new ApiError(400, 'العميل المختار ليس له رقم ضريبي مسجّل — لا يمكن إصدار فاتورة ضريبية متكاملة');
  if (!custAddr || !custAddr.city || !custAddr.district || !custAddr.street) {
    throw new ApiError(400, 'العنوان الوطني للعميل غير مكتمل (المدينة/الحي/الشارع) — أكمله أولاً في بيانات العميل');
  }
}

/** `assertOwnCashier` stays in routes/pos.js (it's a request-auth concern, not a posting one) —
 * callers here must already have validated the cashier before invoking this. */
async function performCheckout(client, user, body) {
  const {
    cashierId, warehouseId, orderType, orderSource, payMethod, payEntityId, payMethodLabel, items,
    customerId, loyaltyPointsToRedeem, customerName, customerPhone, customerArea, orderNote, isFullTaxInvoice,
    sourceOrderId, sourceWorkOrderId, overrideReservation, salespersonId,
  } = body;
  // Both the expired-batch block and the reserved-stock block can only be bypassed by an
  // admin who explicitly asked to (never silently, and never for a cashier — same
  // fixed-role-override pattern used everywhere else in this app, since there's no separate
  // granular-permissions system).
  const allowExpiredOverride = user.role === 'admin';
  const allowReservationOverride = user.role === 'admin' && !!overrideReservation;
  if (!cashierId) throw new ApiError(400, 'يرجى اختيار الكاشير');
  if (!Array.isArray(items) || items.length === 0) throw new ApiError(400, 'السلة فارغة');
  if (payMethod === 'credit_customer' && !customerId) throw new ApiError(400, 'يرجى اختيار العميل للبيع الآجل');

  const { rows: companyRows } = await client.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  const company = companyRows[0];
  if (!company?.vat_number) throw new ApiError(400, 'يرجى إدخال الرقم الضريبي في الإعدادات أولاً');

  const itemIds = items.map((i) => i.itemId);
  const { rows: itemRows } = await client.query('SELECT * FROM items WHERE id = ANY($1::uuid[])', [itemIds]);
  const itemsById = new Map(itemRows.map((i) => [i.id, i]));

  const { rows: bomRows } = await client.query(
    `SELECT b.id AS bom_id, b.output_item_id, b.output_qty, bl.component_item_id, bl.qty AS component_qty
     FROM boms b JOIN bom_lines bl ON bl.bom_id = b.id
     WHERE b.output_item_id = ANY($1::uuid[]) AND b.is_active
     ORDER BY b.created_at DESC`,
    [itemIds]
  );
  const chosenBomIdByItem = new Map();
  const bomByItem = new Map();
  for (const r of bomRows) {
    if (!chosenBomIdByItem.has(r.output_item_id)) chosenBomIdByItem.set(r.output_item_id, r.bom_id);
    if (chosenBomIdByItem.get(r.output_item_id) !== r.bom_id) continue;
    if (!bomByItem.has(r.output_item_id)) bomByItem.set(r.output_item_id, { outputQty: Number(r.output_qty), components: [] });
    bomByItem.get(r.output_item_id).components.push({ componentItemId: r.component_item_id, qty: Number(r.component_qty) });
  }

  const requiresWarehouse = itemRows.some((i) => bomByItem.has(i.id) || i.is_stock_tracked);
  if (requiresWarehouse && !warehouseId) throw new ApiError(400, 'يرجى اختيار المستودع — السلة تحتوي أصنافاً سلعية');
  const effectiveWarehouseId = requiresWarehouse ? warehouseId : (warehouseId || null);

  // Fetched before the line loop (not after, as before) because unit-aware price resolution
  // below needs the customer's own price-list/tier assignment.
  let customerEntity = null;
  if (customerId) {
    const { rows: custRows } = await client.query('SELECT * FROM subledger_entities WHERE id = $1', [customerId]);
    customerEntity = custRows[0];
    if (!customerEntity) throw new ApiError(400, 'عميل غير موجود');
  }

  // Promotions (apparel Phase 2) — one bulk fetch of active promotions + each item's brand/
  // season/department before the line loop, so the per-line application below is a pure,
  // synchronous lookup (no N extra queries). Manual cap permission is also fetched once here,
  // not per line, since it's the same cashier for the whole cart.
  const promoData = await prepareForCart(client, itemIds);
  const manualDiscountCap = items.some((l) => l.manualDiscountPercent > 0)
    ? await getPermissionCap(client, user, 'pos_manual_discount_override')
    : null;

  let subtotal = 0, vat = 0, cogsTotal = 0;
  const lineDetails = [];
  const belowCostWarnings = [];
  const priceMismatchWarnings = [];
  for (const line of items) {
    const item = itemsById.get(line.itemId);
    if (!item) throw new ApiError(400, 'صنف غير موجود');
    const qty = Number(line.qty);
    if (!(qty > 0)) throw new ApiError(400, 'كمية غير صحيحة');
    // `unitId` is whatever the cashier/line explicitly chose to enter/sell in (e.g. "كرتون"
    // instead of the item's plain stock unit); `factor` converts that into the item's
    // STOCK-unit quantity, which is the only quantity issueStock()/BOM scaling/COGS ever
    // use. `qty` itself (the entered amount) stays what pricing/receipt-printing/
    // quantity-break thresholds use — see migration 035's header note on why qty vs
    // entered_qty are kept separate everywhere. Deliberately NOT defaulting to
    // item.sell_unit_id when the caller omits it: an order/quote-sourced invoice line (see
    // routes/salesInvoices.js's from-order handler) passes its qty already converted to the
    // stock unit and must NOT have a second conversion silently reapplied here — the POS
    // cart UI is responsible for defaulting its own unit picker to the item's sell unit and
    // sending that explicitly as line.unitId.
    const unitId = line.unitId || null;
    const factor = unitId ? await itemFactorToStock(client, item, unitId) : 1;
    const stockQty = qty * factor;

    // Lines generated from a sales order/quote carry their own already-negotiated,
    // already-discounted, tax-inclusive effective unit price instead of a freshly resolved
    // catalog/price-list price — e.g. a till sale's price can have moved since the order was
    // agreed, and the order's own line-level discount must survive into the invoice.
    let effectiveUnitPrice;
    let resolvedPriceListId = null;
    if (line.unitPriceOverride != null) {
      effectiveUnitPrice = Number(line.unitPriceOverride);
    } else {
      const resolved = await resolvePrice(client, { item, unitId, qty, customerEntity });
      effectiveUnitPrice = resolved.price;
      resolvedPriceListId = resolved.priceListId;
    }

    // Promotions / manual cashier discount (apparel Phase 2) — never applied to an
    // already-negotiated order/quote line (unitPriceOverride != null), same reasoning as the
    // below-cost check a few lines down. A manual discount on a line takes priority over an
    // auto-promotion for that SAME line (the cashier explicitly chose a discount; stacking it
    // with an auto-promotion is out of scope, see services/promotions.js's header).
    let listPrice = null, promotionId = null, discountSource = null;
    const manualDiscountPercent = Number(line.manualDiscountPercent) || 0;
    if (line.unitPriceOverride == null && manualDiscountPercent > 0) {
      if (manualDiscountCap == null) throw new ApiError(403, 'لا تملك صلاحية تطبيق خصم يدوي على الفاتورة');
      if (manualDiscountPercent > manualDiscountCap) throw new ApiError(400, `الخصم المطلوب (${manualDiscountPercent}%) يتجاوز الحدّ المسموح لك (${manualDiscountCap}%)`);
      listPrice = effectiveUnitPrice;
      effectiveUnitPrice = round2(effectiveUnitPrice * (1 - manualDiscountPercent / 100));
      discountSource = 'manual';
    } else if (line.unitPriceOverride == null) {
      const best = bestPromotionForLine(promoData, item.id, qty, effectiveUnitPrice);
      if (best) {
        listPrice = effectiveUnitPrice;
        effectiveUnitPrice = round2(effectiveUnitPrice - best.discountPerUnit);
        promotionId = best.promotion.id;
        discountSource = 'promotion';
      }
    }

    const effectiveTaxable = line.taxableOverride != null ? !!line.taxableOverride : item.taxable;
    const lineTotal = effectiveUnitPrice * qty;
    let lineVat = 0;
    if (effectiveTaxable) { lineVat = lineTotal - (lineTotal / 1.15); subtotal += lineTotal - lineVat; vat += lineVat; }
    else subtotal += lineTotal;

    let unitCost = 0;
    let resolvedBatchId = line.batchId || null;
    const bom = bomByItem.get(item.id);
    if (bom) {
      let lineCost = 0;
      // Actual-qty override (beauty salon request, point 1): a service's real consumption
      // sometimes differs from its BOM's fixed ratio (e.g. extra dye used on long hair) — the
      // cashier/stylist can override ONE component's qty for THIS sale only, via
      // line.componentOverrides[componentItemId]; any component not named there keeps the
      // normal BOM-ratio formula exactly as before (zero behaviour change when omitted).
      const overrides = line.componentOverrides || {};
      for (const comp of bom.components) {
        const override = overrides[comp.componentItemId];
        const componentQty = override != null ? Number(override) : (comp.qty * stockQty) / bom.outputQty;
        const stock = await issueStock(client, {
          itemId: comp.componentItemId, warehouseId: effectiveWarehouseId, qty: componentQty,
          moveDate: new Date().toISOString().slice(0, 10), note: `استهلاك وصفة — بيع نقاط البيع`,
          refType: 'pos_sale_bom', createdBy: user.id,
        });
        lineCost += stock.unitCost * componentQty;
      }
      unitCost = stockQty > 0 ? lineCost / stockQty : 0;
      cogsTotal += lineCost;
    } else if (item.is_stock_tracked) {
      await assertAvailableForSale(client, {
        itemId: item.id, warehouseId: effectiveWarehouseId, qty: stockQty,
        customerEntityId: customerId || null, allowOverride: allowReservationOverride,
      });
      // FEFO auto-pick: an item opted into batch tracking (item.uses_batches) with no
      // explicit batch chosen gets the earliest-expiring qualifying batch automatically: a
      // cashier should never have to think about this. Falls back to the plain aggregate
      // issue (unchanged behavior) when no single batch has enough left — the sale still
      // succeeds, it just loses batch-level traceability for that line, same as before this
      // phase for any non-batch item.
      if (!resolvedBatchId && item.uses_batches) {
        const fefo = await pickFefoBatch(client, item.id, effectiveWarehouseId, stockQty);
        if (fefo) resolvedBatchId = fefo.id;
      }
      const stock = resolvedBatchId
        ? await deductFromBatch(client, {
            batchId: resolvedBatchId, qty: stockQty, moveDate: new Date().toISOString().slice(0, 10),
            note: 'بيع نقاط البيع', refType: 'pos_sale', refId: null, createdBy: user.id, allowExpired: allowExpiredOverride,
          })
        : await issueStock(client, {
            itemId: item.id, warehouseId: effectiveWarehouseId, qty: stockQty, moveDate: new Date().toISOString().slice(0, 10),
            note: 'بيع نقاط البيع', refType: 'pos_sale', createdBy: user.id,
          });
      unitCost = stock.unitCost;
      cogsTotal += unitCost * stockQty;
      await consumeReservationForSale(client, { itemId: item.id, warehouseId: effectiveWarehouseId, heldForEntityId: customerId || null, qty: stockQty });
    }

    let serialId = null;
    if (item.tracks_serials && line.serialNo) {
      const serial = await getSellableSerial(client, { itemId: item.id, warehouseId: effectiveWarehouseId, serialNo: line.serialNo });
      serialId = serial.id;
    }
    if (line.unitPriceOverride == null) {
      const { belowCost } = checkBelowCost(effectiveUnitPrice, unitCost * factor);
      if (belowCost) belowCostWarnings.push({ itemId: item.id, name: item.name, unitPrice: effectiveUnitPrice, unitCost: unitCost * factor });
    }
    // nozzleId (diesel fuel station request, point 3): a nozzle can only sell against its own
    // currently-OPEN meter reading — this is what actually enforces "a nozzle cannot sell on a
    // closed shift" (closing the reading, which happens at shift close, removes it from the
    // open set). The reading's own snapshotted price (point 9's "approved price") is compared
    // against this line's effective price as a non-blocking warning, same pattern as
    // checkBelowCost above — cost/price control stays a human decision, never an automatic
    // block. Zero effect on any line that doesn't set nozzleId (every other sector).
    let openReading = null;
    if (line.nozzleId) {
      const { rows: readingRows } = await client.query(
        'SELECT * FROM fuel_nozzle_readings WHERE nozzle_id = $1 AND closing_reading IS NULL', [line.nozzleId]
      );
      openReading = readingRows[0];
      if (!openReading) throw new ApiError(400, 'لا توجد قراءة عدّاد مفتوحة لهذه الطرمبة — لا يمكن البيع منها');
      if (Number(effectiveUnitPrice) !== Number(openReading.price_per_liter)) {
        priceMismatchWarnings.push({ itemId: item.id, name: item.name, soldAt: effectiveUnitPrice, approvedAt: Number(openReading.price_per_liter) });
      }
    }
    // staffEntityId (beauty salon request, point 2): per-LINE executing-staff attribution — a
    // different stylist per service on one invoice. Deliberately NOT falling back to the
    // invoice-level salespersonId (apparel's own field below) — the two stay independent so
    // apparel invoices (which never set this) see zero change in commission behaviour.
    lineDetails.push({ item, qty: stockQty, enteredQty: qty, unitId, batchId: resolvedBatchId, serialId, unitPrice: effectiveUnitPrice, taxable: effectiveTaxable, unitCost, priceListId: resolvedPriceListId, listPrice, promotionId, discountSource, staffEntityId: line.staffEntityId || null, nozzleId: line.nozzleId || null });
  }

  // Dye-lot (or any lot_number) mismatch warning — common-foundations-adjacent fabric work:
  // selling two rolls of the "same" color/item but a different lot_number in one transaction
  // is usually a mistake (dye lots can vary slightly), but never actually wrong, so this warns
  // (same warn-don't-block pattern as checkBelowCost above) rather than rejecting the sale.
  const dyeLotWarnings = [];
  const batchIdsUsed = [...new Set(lineDetails.filter((d) => d.batchId).map((d) => d.batchId))];
  if (batchIdsUsed.length > 1) {
    const { rows: usedBatches } = await client.query('SELECT id, item_id, lot_number FROM item_batches WHERE id = ANY($1::uuid[])', [batchIdsUsed]);
    const batchById = new Map(usedBatches.map((b) => [b.id, b]));
    const lotsByItem = new Map();
    for (const d of lineDetails) {
      if (!d.batchId) continue;
      const b = batchById.get(d.batchId);
      if (!b) continue;
      const set = lotsByItem.get(d.item.id) || new Set();
      set.add(b.lot_number || '');
      lotsByItem.set(d.item.id, set);
    }
    for (const d of lineDetails) {
      const set = lotsByItem.get(d.item.id);
      if (set && set.size > 1 && !dyeLotWarnings.some((w) => w.itemId === d.item.id)) {
        dyeLotWarnings.push({ itemId: d.item.id, name: d.item.name, lots: [...set].filter(Boolean) });
      }
    }
  }

  let loyaltyDiscount = 0, pointsRedeemed = 0;
  // Explicit loyalty on/off toggle (apparel Phase 2, migration 046) — loyalty itself (earn on
  // every sale, redeem as a discount) already existed and ran unconditionally; this is the
  // first time it can be switched off. DEFAULT true preserves every existing company's exact
  // behavior until an admin explicitly disables it from settings.
  // SQLite boolean columns come back as raw 0/1 integers (db/pool.js only coerces JS
  // booleans -> 0/1 on WRITE, never the reverse on read) — !! normalizes either shape, same
  // convention already used elsewhere for a company boolean column (see services/scheduler.js
  // / routes/setup.js). A strict !== false/=== false check here would never match 0, so
  // disabling loyalty from settings would have silently done nothing.
  if (customerEntity && !!company.loyalty_enabled) {
    pointsRedeemed = Math.max(0, parseInt(loyaltyPointsToRedeem, 10) || 0);
    const availablePoints = Number(customerEntity.extra?.loyaltyPoints) || 0;
    if (pointsRedeemed > availablePoints) throw new ApiError(400, `رصيد النقاط غير كافٍ (المتاح: ${availablePoints})`);
    if (pointsRedeemed > 0) {
      const rawDiscount = pointsRedeemed * Number(company.loyalty_point_value);
      loyaltyDiscount = Math.min(rawDiscount, subtotal + vat);
    }
  }
  const fullTaxInvoice = Boolean(isFullTaxInvoice);
  if (fullTaxInvoice) assertFullTaxInvoiceCustomer(customerEntity);
  let finalSubtotal = subtotal, finalVat = vat;
  if (loyaltyDiscount > 0 && subtotal > 0) {
    const ratio = Math.max(0, (subtotal + vat - loyaltyDiscount)) / (subtotal + vat);
    finalSubtotal = subtotal * ratio;
    finalVat = vat * ratio;
  }
  const total = finalSubtotal + finalVat;
  const pointsEarned = !company.loyalty_enabled ? 0 : Math.floor(total / Number(company.loyalty_riyal_per_point || 10));

  let payAccount, payEntity = payEntityId || null;
  if (payMethod === 'channel' && payEntityId) {
    payAccount = await getAccountByCode(client, '1150');
  } else if (payMethod === 'credit_customer') {
    payAccount = await getAccountByCode(client, '1100');
    payEntity = customerId;
  } else {
    payAccount = await getAccountByCode(client, '1000');
    payEntity = cashierId;
  }
  const revenueAccount = await getAccountByCode(client, '4000');
  const vatAccount = await getAccountByCode(client, '2100');

  // Tip (beauty salon request, point 2): collected together with the bill but NOT revenue —
  // it's a liability owed to the staff member who earned it (same 2250 account wages/
  // commissions already use), so it's carved OUT of the revenue credit and added to what's
  // collected instead. 0 for every existing caller (nothing before this phase ever sent
  // tipAmount), so this is byte-identical to before when absent. The 2250 line carries NO
  // entityId — see services/commissions.js's computeAndAccrueStaffCommissions for why
  // (employee entities belong to control account 1500, not 2250); the per-staff amount is
  // recorded in staff_payable_accruals instead, right after the entry posts below.
  const tipAmount = round2(Number(body.tipAmount) || 0);
  if (tipAmount > 0 && !body.tipStaffEntityId) throw new ApiError(400, 'يرجى تحديد الموظف المستفيد من الإكرامية');

  const revenueLines = [{ accountId: payAccount.id, debit: total + tipAmount, credit: 0, entityId: payEntity }];
  revenueLines.push({ accountId: revenueAccount.id, debit: 0, credit: finalSubtotal });
  if (finalVat > 0) revenueLines.push({ accountId: vatAccount.id, debit: 0, credit: finalVat });
  if (tipAmount > 0) {
    const wagesPayableAccount = await getAccountByCode(client, '2250');
    revenueLines.push({ accountId: wagesPayableAccount.id, debit: 0, credit: tipAmount });
  }

  const { rows: seqRows } = await client.query(
    "UPDATE seq_counters SET value = value + 1 WHERE name = 'pos_invoice_seq' RETURNING value AS n"
  );
  const number = String(seqRows[0].n).padStart(6, '0');
  // businessDateOverride (طلب F، أداة البيانات التجريبية): نفس نمط تجاوزات المدير الموجودة
  // أصلاً أعلاه (الدفعة المنتهية/الحجز) — بلا هذا لا توجد أي وسيلة لتأريخ فاتورة كاشير فعلياً
  // بتاريخ سابق (performCheckout تستخدم "الآن" دائماً)، وبدونها يستحيل توزيع مبيعات البيانات
  // التجريبية على أشهر السنة المالية كما طُلب. مقصور على admin صراحةً، ويُرفَض بوضوح لغيره
  // بدل تجاهله بصمت — لا كاشير حقيقي يمكنه تأريخ بيع نقدي فعلي بتاريخ آخر.
  if (body.businessDateOverride && user.role !== 'admin') throw new ApiError(403, 'تأريخ الفاتورة يدوياً صلاحية مدير فقط');
  const now = body.businessDateOverride ? new Date(`${body.businessDateOverride}T12:00:00.000Z`) : new Date();
  const isoTs = now.toISOString();
  const businessDate = body.businessDateOverride || computeBusinessDate(now, company.business_day_start_hour);
  const qrBase64 = buildZatcaQR(company.name, company.vat_number, isoTs, total, finalVat);
  const dueDate = (payMethod === 'credit_customer' && customerEntity)
    ? dueDateFromTerms(businessDate, customerEntity.extra?.paymentTerms || 'cash')
    : null;

  const revenueEntry = await postJournalEntry(client, {
    entryDate: businessDate,
    description: `مبيعات نقاط البيع - فاتورة #${number}`,
    reference: number,
    sourceType: 'pos_sale',
    createdBy: user.id,
    lines: revenueLines,
  });

  let cogsEntry = null;
  if (cogsTotal > 0) {
    const cogsAccount = await getAccountByCode(client, '5000');
    const invAccount = await getAccountByCode(client, '1200');
    cogsEntry = await postJournalEntry(client, {
      entryDate: businessDate,
      description: `تكلفة البضاعة المباعة - فاتورة #${number}`,
      reference: number,
      sourceType: 'pos_sale_cogs',
      createdBy: user.id,
      lines: [
        { accountId: cogsAccount.id, debit: cogsTotal, credit: 0 },
        { accountId: invAccount.id, debit: 0, credit: cogsTotal, entityId: effectiveWarehouseId },
      ],
    });
  }

  if (customerEntity) {
    const newPoints = (Number(customerEntity.extra?.loyaltyPoints) || 0) - pointsRedeemed + pointsEarned;
    await client.query(
      `UPDATE subledger_entities SET extra = json_set(extra, '$.loyaltyPoints', $1) WHERE id = $2`,
      [newPoints, customerId]
    );
  }

  // Salesperson commission (apparel Phase 2) — computed only when a salesperson is actually
  // picked on the invoice; otherwise 0, identical to every invoice before this phase.
  const commissionAmount = salespersonId ? await computeInvoiceCommission(client, lineDetails, promoData.scopeByItem) : 0;

  const { rows: invRows } = await client.query(
    `INSERT INTO pos_invoices (number, issued_at, business_date, warehouse_id, cashier_id, order_type, order_source, pay_method_label,
       pay_account_id, pay_entity_id, subtotal, vat, total, cogs_total, qr_base64, journal_entry_id, cogs_entry_id, created_by,
       customer_id, loyalty_points_earned, loyalty_points_redeemed, loyalty_discount,
       customer_name, customer_phone, customer_area, order_note, is_full_tax_invoice, source_order_id, due_date, source_work_order_id,
       salesperson_id, commission_amount)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32) RETURNING *`,
    [number, isoTs, businessDate, effectiveWarehouseId, cashierId, orderType || 'محلي', orderSource || 'محلي', payMethodLabel || payMethod,
      payAccount.id, payEntity, finalSubtotal, finalVat, total, cogsTotal, qrBase64, revenueEntry.id, cogsEntry?.id || null, user.id,
      customerId || null, pointsEarned, pointsRedeemed, loyaltyDiscount,
      (customerName || '').trim() || null, (customerPhone || '').trim() || null, (customerArea || '').trim() || null, (orderNote || '').trim() || null,
      fullTaxInvoice, sourceOrderId || null, dueDate, sourceWorkOrderId || null,
      salespersonId || null, commissionAmount]
  );
  const invoice = invRows[0];
  for (const d of lineDetails) {
    const { rows: lineRows } = await client.query(
      `INSERT INTO pos_invoice_lines (invoice_id, item_id, qty, unit_price, taxable, unit_cost, unit_id, entered_qty, batch_id, serial_id, price_list_id, list_price, promotion_id, discount_source, staff_entity_id, nozzle_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) RETURNING id`,
      [invoice.id, d.item.id, d.qty, d.unitPrice, d.taxable, d.unitCost, d.unitId || null, d.enteredQty, d.batchId || null, d.serialId || null, d.priceListId || null, d.listPrice || null, d.promotionId || null, d.discountSource || null, d.staffEntityId || null, d.nozzleId || null]
    );
    if (d.serialId) await markSerialSold(client, d.serialId, lineRows[0].id);
  }

  if (tipAmount > 0) {
    await client.query(
      `INSERT INTO staff_payable_accruals (employee_entity_id, kind, amount, source_type, source_id, journal_entry_id, created_by)
       VALUES ($1,'tip',$2,'pos_invoice',$3,$4,$5)`,
      [body.tipStaffEntityId, tipAmount, invoice.id, revenueEntry.id, user.id]
    );
  }

  // Per-staff service commission (beauty salon request, point 3) — only when at least one
  // line actually names an executing staff member; otherwise a no-op query-free skip, same as
  // apparel's commissionAmount above.
  if (lineDetails.some((d) => d.staffEntityId)) {
    await computeAndAccrueStaffCommissions(client, { lineDetails, invoiceId: invoice.id, createdBy: user.id, entryDate: businessDate });
  }

  return {
    ...invoice,
    lines: lineDetails.map((d) => ({ itemId: d.item.id, name: d.item.name, qty: d.enteredQty, price: d.unitPrice, unitId: d.unitId })),
    belowCostWarnings,
    priceMismatchWarnings,
    dyeLotWarnings,
    customer_vat_number: customerEntity?.extra?.vatNumber || null,
    customer_trade_name: customerEntity?.extra?.tradeName || null,
    customer_entity_name: customerEntity?.name || null,
    customer_address: customerEntity?.extra?.address || null,
  };
}

async function remainingReturnableByItem(client, originalInvoiceId) {
  const { rows: soldLines } = await client.query(
    `SELECT item_id, qty, unit_price, taxable, unit_cost FROM pos_invoice_lines WHERE invoice_id = $1`,
    [originalInvoiceId]
  );
  const { rows: returnedLines } = await client.query(
    `SELECT l.item_id, COALESCE(SUM(l.qty),0)::numeric AS returned_qty
     FROM pos_invoice_lines l
     JOIN pos_invoices inv ON inv.id = l.invoice_id
     WHERE inv.original_invoice_id = $1 AND inv.doc_type = 'credit_note'
     GROUP BY l.item_id`,
    [originalInvoiceId]
  );
  const returnedByItem = new Map(returnedLines.map((r) => [r.item_id, Number(r.returned_qty)]));
  return soldLines.map((l) => ({
    itemId: l.item_id,
    soldQty: Number(l.qty),
    unitPrice: Number(l.unit_price),
    taxable: l.taxable,
    unitCost: Number(l.unit_cost),
    alreadyReturnedQty: returnedByItem.get(l.item_id) || 0,
    remainingQty: Number(l.qty) - (returnedByItem.get(l.item_id) || 0),
  }));
}

/** `reason`: new, optional, structured (migration 034's return_reason column) — previously only
 * ever folded into the journal entry's free-text description. `qr_base64` is now populated on
 * every credit note too (it was silently omitted before this extraction — a real ZATCA gap,
 * fixed here rather than carried forward, since a Phase-1 simplified credit note needs a QR
 * exactly like its originating invoice does). */
async function performReturn(client, user, originalInvoiceId, lines, reason, opts = {}) {
  const { refundMode, voucherExpiresDays, businessDateOverride } = opts;
  if (businessDateOverride && user.role !== 'admin') throw new ApiError(403, 'تأريخ المردود يدوياً صلاحية مدير فقط');
  const { rows: origRows } = await client.query('SELECT * FROM pos_invoices WHERE id = $1 FOR UPDATE', [originalInvoiceId]);
  const original = origRows[0];
  if (!original) throw new ApiError(404, 'فاتورة غير موجودة');
  if (original.doc_type !== 'sale') throw new ApiError(400, 'لا يمكن إرجاع إشعار دائن');
  // فاتورة إقامة فندقية: إيرادها على حسابات بنودها (4300/4310/التزام رسوم...) لا 4000، فعكسها هنا
  // يُخطئ الحساب. فاتورة الكاشير المحمَّلة على الغرفة (kind='pos') بيع عادي وتُرجَع من هنا كالمعتاد.
  const { rows: hotelRows } = await client.query("SELECT 1 FROM hotel_folio_charges WHERE invoice_id = $1 AND kind != 'pos' LIMIT 1", [originalInvoiceId]);
  if (hotelRows[0]) throw new ApiError(400, 'هذه فاتورة إقامة فندقية — أصدر الإشعار الدائن من شاشة حساب النزيل');

  // نافذة إرجاع قابلة للضبط (طلب E، مرحلة 2) — NULL/0 = بلا حد، يحافظ على السلوك الحالي 100%
  // لكل الشركات حتى تُضبَط صراحةً من الإعدادات.
  const { rows: windowCompanyRows } = await client.query('SELECT return_window_days FROM companies ORDER BY created_at LIMIT 1');
  const returnWindowDays = windowCompanyRows[0]?.return_window_days;
  if (returnWindowDays) {
    const daysSinceSale = (Date.now() - new Date(original.issued_at).getTime()) / 86400000;
    if (daysSinceSale > returnWindowDays) throw new ApiError(400, `تجاوزت مهلة الإرجاع المسموحة (${returnWindowDays} يوماً من تاريخ البيع)`);
  }
  if (refundMode === 'voucher' && !original.customer_id) throw new ApiError(400, 'إصدار قسيمة بدل الاسترداد يتطلب عميلاً محدَّداً على الفاتورة الأصلية');

  const returnable = await remainingReturnableByItem(client, originalInvoiceId);
  const returnableByItem = new Map(returnable.map((r) => [r.itemId, r]));

  let subtotal = 0, vat = 0, cogsTotal = 0;
  const lineDetails = [];
  for (const line of lines) {
    const qty = Number(line.qty);
    if (!(qty > 0)) throw new ApiError(400, 'كمية غير صحيحة ضمن سطور الإرجاع');
    const src = returnableByItem.get(line.itemId);
    if (!src) throw new ApiError(400, 'هذا الصنف غير موجود في الفاتورة الأصلية');
    if (qty > src.remainingQty) throw new ApiError(400, `الكمية المطلوب إرجاعها تتجاوز المتبقي القابل للإرجاع (${src.remainingQty})`);
    const lineTotal = src.unitPrice * qty;
    let lineVat = 0;
    if (src.taxable) { lineVat = lineTotal - (lineTotal / 1.15); subtotal += lineTotal - lineVat; vat += lineVat; }
    else subtotal += lineTotal;
    lineDetails.push({ itemId: line.itemId, qty, unitPrice: src.unitPrice, taxable: src.taxable, unitCost: src.unitCost });
  }
  const total = subtotal + vat;

  const { rows: itemRows } = await client.query(
    'SELECT id, is_stock_tracked, tracks_serials FROM items WHERE id = ANY($1::uuid[])',
    [lineDetails.map((d) => d.itemId)]
  );
  const trackedById = new Map(itemRows.map((i) => [i.id, i.is_stock_tracked]));
  const tracksSerialsById = new Map(itemRows.map((i) => [i.id, i.tracks_serials]));
  const { rows: bomOutputRows } = await client.query(
    `SELECT DISTINCT output_item_id FROM boms WHERE output_item_id = ANY($1::uuid[]) AND is_active`,
    [lineDetails.map((d) => d.itemId)]
  );
  const bomOutputIds = new Set(bomOutputRows.map((r) => r.output_item_id));

  const { rows: companyRows } = await client.query('SELECT * FROM companies ORDER BY created_at LIMIT 1');
  const company = companyRows[0];
  const now = businessDateOverride ? new Date(`${businessDateOverride}T12:00:00.000Z`) : new Date();
  const isoTs = now.toISOString();
  const entryDate = businessDateOverride || computeBusinessDate(now, company?.business_day_start_hour ?? 6);

  for (const d of lineDetails) {
    if (trackedById.get(d.itemId) && !bomOutputIds.has(d.itemId) && original.warehouse_id) {
      await receiveStock(client, {
        itemId: d.itemId, warehouseId: original.warehouse_id, qty: d.qty, unitCost: d.unitCost,
        moveDate: entryDate, note: 'مردود مبيعات', refType: 'pos_return', createdBy: user.id,
      });
      cogsTotal += d.unitCost * d.qty;
    }
    // A serial-tracked unit coming back puts that exact physical unit back 'in_stock' — match
    // up to `qty` of the original invoice's still-sold lines for this item (each one line =
    // one serialed unit, by how performCheckout records them) and flip them back.
    if (tracksSerialsById.get(d.itemId)) {
      const { rows: soldSerialLines } = await client.query(
        `SELECT l.id FROM pos_invoice_lines l JOIN item_serials s ON s.id = l.serial_id
         WHERE l.invoice_id = $1 AND l.item_id = $2 AND s.status = 'sold' LIMIT $3`,
        [originalInvoiceId, d.itemId, Math.trunc(d.qty)]
      );
      for (const row of soldSerialLines) await markSerialReturned(client, row.id);
    }
  }

  const revenueAccount = await getAccountByCode(client, '4000');
  const vatAccount = await getAccountByCode(client, '2100');
  const revenueLines = [{ accountId: revenueAccount.id, debit: subtotal, credit: 0 }];
  if (vat > 0) revenueLines.push({ accountId: vatAccount.id, debit: vat, credit: 0 });
  // قسيمة/رصيد عميل بدل الاسترداد النقدي/للحساب (طلب E، مرحلة 2) — الفرق الوحيد عن السلوك
  // الافتراضي: الطرف الدائن هو حساب الالتزام 2200 (نفسه المُستخدَم للدفعات المقدمة، انظر
  // migration 046) بدل حساب الدفع الأصلي؛ الإيراد/الضريبة المعكوسان أعلاه لا يتغيّران.
  const creditAccountId = refundMode === 'voucher' ? (await getAccountByCode(client, '2200')).id : original.pay_account_id;
  revenueLines.push({ accountId: creditAccountId, debit: 0, credit: total, entityId: refundMode === 'voucher' ? null : original.pay_entity_id });

  const { rows: seqRows } = await client.query(
    "UPDATE seq_counters SET value = value + 1 WHERE name = 'pos_credit_note_seq' RETURNING value AS n"
  );
  const number = `CN-${String(seqRows[0].n).padStart(6, '0')}`;

  const revenueEntry = await postJournalEntry(client, {
    entryDate, description: `مردود مبيعات - إشعار دائن #${number} (مرجع فاتورة #${original.number})${reason ? ' — ' + reason : ''}`,
    reference: number, sourceType: 'pos_return', createdBy: user.id, lines: revenueLines,
  });

  let cogsEntry = null;
  if (cogsTotal > 0) {
    const cogsAccount = await getAccountByCode(client, '5000');
    const invAccount = await getAccountByCode(client, '1200');
    cogsEntry = await postJournalEntry(client, {
      entryDate, description: `عكس تكلفة البضاعة المباعة - إشعار دائن #${number}`,
      reference: number, sourceType: 'pos_return_cogs', createdBy: user.id,
      lines: [
        { accountId: invAccount.id, debit: cogsTotal, credit: 0, entityId: original.warehouse_id },
        { accountId: cogsAccount.id, debit: 0, credit: cogsTotal },
      ],
    });
  }

  const qrBase64 = company?.vat_number ? buildZatcaQR(company.name, company.vat_number, isoTs, total, vat) : null;

  const { rows: cnRows } = await client.query(
    `INSERT INTO pos_invoices (number, issued_at, business_date, doc_type, original_invoice_id, warehouse_id, cashier_id, order_type, order_source,
       pay_method_label, pay_account_id, pay_entity_id, subtotal, vat, total, cogs_total, journal_entry_id, cogs_entry_id, created_by, qr_base64, return_reason, customer_id)
     VALUES ($1,$2,$3,'credit_note',$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,
    [number, isoTs, entryDate, original.id, original.warehouse_id, original.cashier_id, original.order_type, original.order_source,
      refundMode === 'voucher' ? 'قسيمة/رصيد عميل' : original.pay_method_label,
      refundMode === 'voucher' ? creditAccountId : original.pay_account_id,
      refundMode === 'voucher' ? null : original.pay_entity_id,
      subtotal, vat, total, cogsTotal,
      revenueEntry.id, cogsEntry?.id || null, user.id, qrBase64, reason || null, original.customer_id || null]
  );
  const creditNote = cnRows[0];
  for (const d of lineDetails) {
    await client.query(
      `INSERT INTO pos_invoice_lines (invoice_id, item_id, qty, unit_price, taxable, unit_cost) VALUES ($1,$2,$3,$4,$5,$6)`,
      [creditNote.id, d.itemId, d.qty, d.unitPrice, d.taxable, d.unitCost]
    );
  }

  let voucher = null;
  if (refundMode === 'voucher') {
    voucher = await issueVoucherFromReturn(client, {
      customerEntityId: original.customer_id, netAmount: subtotal, vatAmount: vat,
      refType: 'sales_return', refId: creditNote.id, journalEntryId: revenueEntry.id, invoiceId: creditNote.id,
      expiresDays: voucherExpiresDays, createdBy: user.id, note: `قسيمة من مردود الفاتورة #${original.number}`,
    });
  }

  return { ...creditNote, original_invoice_number: original.number, voucher: voucher ? { code: voucher.voucher_code, amount: total, expiresAt: voucher.expires_at } : null };
}

/**
 * تبادل سريع لمقاس/لون آخر بفارق سعر (طلب E، مرحلة 2) — إرجاع الصنف القديم + بيع الصنف
 * الجديد في معاملة واحدة، بلا أي محاسبة جديدة: كلاهما مستند مستقل متوازن تماماً كالمعتاد
 * (performReturn يُرجع المبلغ لنفس حساب الدفع الأصلي، performCheckout يُحصِّل سعر الصنف
 * الجديد بالكامل)، والفرق الفعلي الذي يدفعه/يسترده العميل هو ببساطة صافي أثرهما على نفس
 * حساب النقد/الآجل — لا حاجة لأي قيد "فارق" منفصل. يُعاد الفرق (موجب = على العميل دفعه،
 * سالب = له) للواجهة لعرضه فقط. مشترك بين routes/pos.js (كاشير) وroutes/salesReturns.js
 * (محاسب/مدير) بدل تكرار المنطق في الراوترين.
 */
async function performExchange(client, user, body) {
  const { originalInvoiceId, returnLines, newLines, reason, cashierId, warehouseId, payMethod, payMethodLabel, payEntityId, isFullTaxInvoice, loyaltyPointsToRedeem } = body;
  if (!originalInvoiceId) throw new ApiError(400, 'يرجى تحديد الفاتورة الأصلية');
  if (!Array.isArray(returnLines) || returnLines.length === 0) throw new ApiError(400, 'اختر صنفاً واحداً على الأقل لإرجاعه');
  const creditNote = await performReturn(client, user, originalInvoiceId, returnLines, reason || 'تبادل');
  let newInvoice = null;
  if (Array.isArray(newLines) && newLines.length > 0) {
    const { rows: origRows } = await client.query('SELECT * FROM pos_invoices WHERE id = $1', [originalInvoiceId]);
    const original = origRows[0];
    newInvoice = await performCheckout(client, user, {
      cashierId: cashierId || original.cashier_id, warehouseId: warehouseId || original.warehouse_id,
      payMethod: payMethod || original.pay_method_label, payEntityId, payMethodLabel,
      customerId: original.customer_id, isFullTaxInvoice, loyaltyPointsToRedeem, items: newLines,
    });
    await client.query('UPDATE pos_invoices SET exchange_new_invoice_id = $1 WHERE id = $2', [newInvoice.id, creditNote.id]);
  }
  const priceDifference = (newInvoice?.total || 0) - creditNote.total;
  return { creditNote, newInvoice, priceDifference };
}

module.exports = { performCheckout, performReturn, performExchange, remainingReturnableByItem, buildZatcaQR, assertFullTaxInvoiceCustomer };
