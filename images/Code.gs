/**
 * ============================================================================
 * KMA STUDIO — Storefront & Operations Automation Backend v2.3.2 (Google Apps Script)
 * Bound to Google Sheet: KMA_STUDIO_OS_2026
 * ============================================================================
 * Required Script Properties:
 *   - SLIPS_FOLDER_ID
 *   - PDFS_FOLDER_ID
 *   - TEMPLATE_01_ID  (Order Confirmation PDF)
 *   - TEMPLATE_02_ID  (Verified Official Receipt PDF)
 *   - TEMPLATE_03_ID  (Revised Order Confirmation PDF)
 */

const TIMEZONE = 'Asia/Bangkok';
const STUDIO_NAME = 'KMA STUDIO';
const STUDIO_EMAIL_DISPLAY = 'kmastudio.th@gmail.com';
const DEFAULT_DAILY_EMAIL_SAFETY_CAP = 85;
const FREE_GMAIL_DAILY_LIMIT = 100;

// Formula C Safe Fallback Defaults (used ONLY when 00_Settings key is blank/missing)
const DEFAULT_DELIVERY_FEE = 60;
const DEFAULT_FREE_SHIPPING_MIN_QTY = 5;
const DEFAULT_PROMO_SCOPE = 'ONLY_SH02';
const DEFAULT_BUNDLE_DISCOUNT_RULE = '2:30,3:60,4:90,5+:18';
const DEFAULT_PROMO_LABEL = 'ข้อเสนอพิเศษชุดครอบครัว — Family Set';
const FAMILY_SET_DISCOUNT_LABEL = 'ส่วนลดชุดครอบครัว (Family Set)';

const SHEETS = {
  SETTINGS: '00_Settings',
  CATALOG: '01_Products_Catalog',
  ORDERS: '02_Orders',
  ITEMS: '03_Order_Items',
  FINANCE: '04_Finance_Verification',
  REVISIONS: '05_Revision_Log'
};

// Strict whitelist of storefront-safe settings exposed via doGet(e)
// NEVER expose Artist_Royalty_Rate, HQ_Contribution_Rate, Packaging_Cost_Unit, or Unit_Cost
const SAFE_PUBLIC_SETTING_KEYS = [
  'Store_Status',
  'Delivery_Fee',
  'Free_Shipping_Min',
  'Free_Shipping_Min_Qty',
  'Promo_Active',
  'Promo_Scope',
  'Bundle_Discount_Rule',
  'Promo_Label',
  'Bank_Account_Info',
  'QR_Image_URL',
  'Default_Terms',
  'Current_Preorder_Batch'
];

// ============================================================================
// 1. CUSTOM MENU (onOpen) & SAFE UI HELPER
// ============================================================================

function getSafeUi_() {
  try {
    return SpreadsheetApp.getUi();
  } catch (err) {
    return null;
  }
}

function notifyUi_(ui, message) {
  if (ui) {
    ui.alert(message);
  } else {
    Logger.log(message);
  }
}

function onOpen() {
  const ui = getSafeUi_();
  if (!ui) return;
  ui.createMenu('KMA STUDIO Automation')
    .addItem('1. รับรองยอดและออกใบเสร็จ (Verified Receipts)', 'processVerifiedReceipts')
    .addItem('2. ออกใบยืนยันฉบับแก้ไข (Process Revisions)', 'processRevisions')
    .addItem('3. ส่งอีเมลค้างคิว (Retry Queued Emails)', 'retryQueuedEmails')
    .addToUi();
}

// ============================================================================
// 2. SHARED PURE PRICING & PROMOTION ENGINE (v2.3 — SINGLE SOURCE OF TRUTH)
// ============================================================================

function toNumberOrDefault_(val, defaultVal) {
  if (val === undefined || val === null || String(val).trim() === '') {
    return defaultVal;
  }
  const n = Number(val);
  return isNaN(n) ? defaultVal : n;
}

function toStringOrDefault_(val, defaultVal) {
  const s = val === undefined || val === null ? '' : String(val).trim();
  return s || defaultVal;
}

function deriveDesignGroup_(item) {
  if (!item) return 'OTHER';
  if (item.designGroup) return String(item.designGroup).trim().toUpperCase();
  const raw = String(
    item.ipDesignRef ||
      item.IP_Design_Ref ||
      item.designKey ||
      item.skuId ||
      item.SKU_ID ||
      item.sku_id ||
      ''
  )
    .trim()
    .toUpperCase();

  if (raw.indexOf('SH01') !== -1) return 'SH01';
  if (raw.indexOf('SH02') !== -1) return 'SH02';

  const prefixMatch = raw.match(/^(?:IP-|KMA-)([A-Z0-9]+)/);
  if (prefixMatch) return prefixMatch[1];

  return raw.replace(/-(BLK|WHT|BLACK|WHITE).*$/, '') || 'OTHER';
}

function parseBundleDiscountRule_(ruleStr) {
  const exactTiers = {};
  const openTiers = [];
  const raw = String(ruleStr || '').trim();
  if (!raw) return { exactTiers: exactTiers, openTiers: openTiers };

  const parts = raw.split(',');
  for (let i = 0; i < parts.length; i++) {
    const token = String(parts[i] || '').trim();
    if (!token) continue;
    const kv = token.split(':');
    if (kv.length !== 2) continue;
    const keyPart = String(kv[0] || '').trim();
    const valNum = Number(String(kv[1] || '').trim());
    if (isNaN(valNum) || valNum < 0) continue;

    if (/\+$/.test(keyPart)) {
      const minQty = Math.floor(Number(keyPart.slice(0, -1)));
      if (!isNaN(minQty) && minQty > 0) {
        openTiers.push({ minQty: minQty, perUnit: valNum });
      }
    } else {
      const exactQty = Math.floor(Number(keyPart));
      if (!isNaN(exactQty) && exactQty > 0) {
        exactTiers[exactQty] = valNum;
      }
    }
  }

  openTiers.sort(function (a, b) {
    return b.minQty - a.minQty;
  });

  return { exactTiers: exactTiers, openTiers: openTiers };
}

function computeBundleDiscountForQty_(qty, parsedRule) {
  const q = Math.floor(Number(qty || 0));
  if (q < 2 || !parsedRule) return 0;

  if (Object.prototype.hasOwnProperty.call(parsedRule.exactTiers, q)) {
    return Number(parsedRule.exactTiers[q] || 0);
  }

  for (let i = 0; i < parsedRule.openTiers.length; i++) {
    const tier = parsedRule.openTiers[i];
    if (q >= tier.minQty) {
      return tier.perUnit * q;
    }
  }

  return 0;
}

/**
 * Pure Pricing & Promotion Engine (Identical logic in backend/Code.gs and frontend app.js)
 * @param {Array<Object>} items - [{ skuId, ipDesignRef, qty, unitPrice }, ...]
 * @param {Object} settings - Settings map from 00_Settings
 * @param {string} fulfillmentType - 'DELIVERY' | 'STUDIO_PICKUP' | Thai label
 */
function calculateOrderPricing(items, settings, fulfillmentType) {
  const cfg = settings || {};
  const list = Array.isArray(items) ? items : [];

  const promoActive = isTruthy_(cfg.Promo_Active);
  const promoScope = toStringOrDefault_(cfg.Promo_Scope, DEFAULT_PROMO_SCOPE).toUpperCase();
  const ruleStr = toStringOrDefault_(cfg.Bundle_Discount_Rule, DEFAULT_BUNDLE_DISCOUNT_RULE);
  const promoLabel = toStringOrDefault_(cfg.Promo_Label, DEFAULT_PROMO_LABEL);
  const parsedRule = parseBundleDiscountRule_(ruleStr);

  let grossSubtotal = 0;
  let totalCartQty = 0;
  const qtyByGroup = {};

  for (let i = 0; i < list.length; i++) {
    const it = list[i];
    if (!it) continue;
    const qty = Math.floor(Number(it.qty != null ? it.qty : it.Qty || 0));
    const unitPrice = Number(
      it.unitPrice != null
        ? it.unitPrice
        : it.Unit_Price != null
        ? it.Unit_Price
        : it.Unit_Price_Snapshot || 0
    );
    if (qty <= 0) continue;

    grossSubtotal += unitPrice * qty;
    totalCartQty += qty;

    const group = deriveDesignGroup_(it);
    qtyByGroup[group] = (qtyByGroup[group] || 0) + qty;
  }

  let rawDiscount = 0;
  let qualifyingQty = 0;
  if (promoActive && promoScope !== 'OFF' && ruleStr) {
    if (promoScope === 'ONLY_SH02') {
      qualifyingQty = qtyByGroup.SH02 || 0;
      rawDiscount = computeBundleDiscountForQty_(qualifyingQty, parsedRule);
    } else if (promoScope === 'PER_DESIGN') {
      const groups = Object.keys(qtyByGroup);
      for (let g = 0; g < groups.length; g++) {
        const gQty = qtyByGroup[groups[g]] || 0;
        const gDisc = computeBundleDiscountForQty_(gQty, parsedRule);
        if (gDisc > 0) {
          qualifyingQty += gQty;
          rawDiscount += gDisc;
        }
      }
    } else if (promoScope === 'ALL_MIX') {
      qualifyingQty = totalCartQty;
      rawDiscount = computeBundleDiscountForQty_(totalCartQty, parsedRule);
    }
  }

  const discountAmount = Math.min(Math.max(0, rawDiscount), grossSubtotal);
  const netSubtotal = Math.max(0, grossSubtotal - discountAmount);

  const fStr = String(fulfillmentType || 'STUDIO_PICKUP').trim().toUpperCase();
  const isDelivery = fStr === 'DELIVERY' || String(fulfillmentType || '').indexOf('จัดส่ง') !== -1;

  const deliveryFee = toNumberOrDefault_(cfg.Delivery_Fee, DEFAULT_DELIVERY_FEE);
  const freeMinQty = toNumberOrDefault_(cfg.Free_Shipping_Min_Qty, DEFAULT_FREE_SHIPPING_MIN_QTY);
  const freeMinAmt = toNumberOrDefault_(cfg.Free_Shipping_Min, 0);

  const freeShippingByQty = freeMinQty > 0 && totalCartQty >= freeMinQty;
  const freeShippingByAmount = freeMinAmt > 0 && netSubtotal >= freeMinAmt;
  const isFreeShipping = isDelivery && (freeShippingByQty || freeShippingByAmount);

  const shippingFee = !isDelivery ? 0 : isFreeShipping ? 0 : deliveryFee;
  const grandTotal = netSubtotal + shippingFee;

  const effectivePromoLabel = promoLabel || DEFAULT_PROMO_LABEL;
  const promoDisplayLabel =
    discountAmount > 0 && promoScope === 'ONLY_SH02' && qualifyingQty > 0
      ? effectivePromoLabel + ' (ลายพี่สหัส ' + qualifyingQty + ' ตัว)'
      : effectivePromoLabel;
  const promoDetail =
    discountAmount > 0
      ? promoDisplayLabel + ' [' + promoScope + ': -' + discountAmount + ' THB]'
      : '';

  return {
    grossSubtotal: grossSubtotal,
    discountAmount: discountAmount,
    netSubtotal: netSubtotal,
    shippingFee: shippingFee,
    grandTotal: grandTotal,
    totalCartQty: totalCartQty,
    qualifyingQty: qualifyingQty,
    qtyByGroup: qtyByGroup,
    isDelivery: isDelivery,
    isFreeShipping: isFreeShipping,
    freeShippingByQty: freeShippingByQty,
    freeShippingByAmount: freeShippingByAmount,
    freeMinQty: freeMinQty,
    freeMinAmt: freeMinAmt,
    promoActive: promoActive,
    promoScope: promoScope,
    promoLabel: effectivePromoLabel,
    promoDisplayLabel: promoDisplayLabel,
    promoDetail: promoDetail
  };
}

// ============================================================================
// 3. WEB APP ENDPOINTS (doGet / doPost)
// ============================================================================

/**
 * Public Catalog & Safe Settings Endpoint
 * SECURITY BOUNDARY:
 * - Returns ONLY active products (Is_Active = TRUE) with Unit_Cost explicitly stripped.
 * - Returns ONLY storefront-safe settings in SAFE_PUBLIC_SETTING_KEYS.
 * - NEVER reads or exposes internal rates, Unit_Cost, customer, order, slip, or finance data.
 */
function doGet(e) {
  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const allSettings = readSettingsMap_(ss);

    // Strictly whitelisted public settings ONLY
    const safeSettings = {
      Store_Status: String(allSettings.Store_Status || 'OPEN').trim(),
      Delivery_Fee: toNumberOrDefault_(allSettings.Delivery_Fee, DEFAULT_DELIVERY_FEE),
      Free_Shipping_Min: toNumberOrDefault_(allSettings.Free_Shipping_Min, 0),
      Free_Shipping_Min_Qty: toNumberOrDefault_(
        allSettings.Free_Shipping_Min_Qty,
        DEFAULT_FREE_SHIPPING_MIN_QTY
      ),
      Promo_Active: isTruthy_(allSettings.Promo_Active) ? 'TRUE' : 'FALSE',
      Promo_Scope: toStringOrDefault_(allSettings.Promo_Scope, DEFAULT_PROMO_SCOPE).toUpperCase(),
      Bundle_Discount_Rule: toStringOrDefault_(
        allSettings.Bundle_Discount_Rule,
        DEFAULT_BUNDLE_DISCOUNT_RULE
      ),
      Promo_Label: toStringOrDefault_(allSettings.Promo_Label, DEFAULT_PROMO_LABEL),
      Bank_Account_Info: String(allSettings.Bank_Account_Info || '').trim(),
      QR_Image_URL: String(allSettings.QR_Image_URL || '').trim(),
      Default_Terms: String(allSettings.Default_Terms || '').trim(),
      Current_Preorder_Batch: String(
        allSettings.Current_Preorder_Batch || allSettings.Current_Batch_Code || ''
      ).trim()
    };

    const catalogSheet = ss.getSheetByName(SHEETS.CATALOG);
    const catalogRows = readSheetObjects_(catalogSheet);
    const activeProducts = [];

    for (let i = 0; i < catalogRows.length; i++) {
      const row = catalogRows[i].data;
      if (!isTruthy_(row.Is_Active)) continue;

      // Explicitly build safe product object — NEVER include Unit_Cost
      activeProducts.push({
        SKU_ID: String(row.SKU_ID || '').trim(),
        IP_Design_Ref: String(row.IP_Design_Ref || '').trim(),
        Product_Name: String(row.Product_Name || '').trim(),
        Size_Label: String(row.Size_Label || '').trim(),
        Sale_Mode: String(row.Sale_Mode || 'PRE_ORDER').trim().toUpperCase(),
        Unit_Price: Number(row.Unit_Price || 0),
        Stock_Qty: Number(row.Stock_Qty || 0),
        Product_Terms: String(row.Product_Terms || '').trim(),
        Image_URL: String(row.Image_URL || '').trim(),
        Version: Number(row.Version || 1)
      });
    }

    return jsonResponse_({
      ok: true,
      settings: safeSettings,
      products: activeProducts
    });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: 'ไม่สามารถโหลดข้อมูลร้านค้าได้: ' + err.message
    });
  }
}

/**
 * Order Submission Endpoint (CORS-safe text/plain JSON body)
 * - Uses LockService.getScriptLock() for atomic stock checks & sequential IDs
 * - Ignores client-submitted totals and recalculates strictly via calculateOrderPricing()
 * - Checks & decrements Stock_Qty ONLY for IN_STOCK items
 * - Keeps 03_Order_Items strictly clean SKU rows (no discount rows)
 * - Appends Discount_Amount & Promo_Detail only after Acceptance_Status in 02_Orders
 */
function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
  } catch (lockErr) {
    return jsonResponse_({
      ok: false,
      error: 'ขณะนี้มีผู้ใช้งานจำนวนมาก กรุณากดยืนยันอีกครั้งในอีกสักครู่'
    });
  }

  try {
    const rawBody = e && e.postData && e.postData.contents ? e.postData.contents : '';
    if (!rawBody) {
      return jsonResponse_({ ok: false, error: 'ไม่พบข้อมูลคำสั่งซื้อที่ส่งมา' });
    }

    const payload = JSON.parse(rawBody);
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const settings = readSettingsMap_(ss);

    if (String(settings.Store_Status || 'OPEN').trim().toUpperCase() !== 'OPEN') {
      return jsonResponse_({ ok: false, error: 'ขณะนี้ร้านค้าปิดรับคำสั่งซื้อชั่วคราว' });
    }

    // Validate required customer fields (LINE ID & Camp_Group_Note are optional)
    const customerName = String(payload.customer_name || '').trim();
    const phone = String(payload.phone || '').trim();
    const email = String(payload.email || '').trim();
    const lineId = String(payload.line_id || '').trim();
    const campGroupNote = String(payload.camp_group_note || '').trim();
    const fulfillmentCode = String(payload.fulfillment_type || 'STUDIO_PICKUP').trim().toUpperCase();
    const isDelivery = fulfillmentCode === 'DELIVERY' || fulfillmentCode === 'จัดส่งพัสดุ';
    const fulfillmentLabel = isDelivery ? 'จัดส่งพัสดุ' : 'รับเองที่ KMA STUDIO';
    const shippingAddress = isDelivery ? String(payload.shipping_address || '').trim() : '-';
    const reqItems = Array.isArray(payload.items) ? payload.items : [];

    if (!customerName || !phone || !email) {
      return jsonResponse_({ ok: false, error: 'กรุณากรอกข้อมูลผู้สั่งซื้อให้ครบถ้วน' });
    }
    if (isDelivery && !shippingAddress) {
      return jsonResponse_({ ok: false, error: 'กรุณากรอกที่อยู่จัดส่งพัสดุ' });
    }
    if (reqItems.length === 0) {
      return jsonResponse_({ ok: false, error: 'ไม่พบรายการสินค้าในคำสั่งซื้อ' });
    }

    // Load catalog and strictly recalculate prices & stock
    const catalogSheet = ss.getSheetByName(SHEETS.CATALOG);
    const catalogHeaderMap = getHeaderMap_(catalogSheet);
    const catalogRows = readSheetObjects_(catalogSheet);
    const catalogBySku = {};
    for (let i = 0; i < catalogRows.length; i++) {
      const skuKey = String(catalogRows[i].data.SKU_ID || '').trim();
      if (skuKey) catalogBySku[skuKey] = catalogRows[i];
    }

    // Merge duplicate SKU lines if any
    const mergedQtyBySku = {};
    const skuOrder = [];
    for (let i = 0; i < reqItems.length; i++) {
      const skuId = String(reqItems[i].sku_id || '').trim();
      const qty = Math.floor(Number(reqItems[i].qty || 0));
      if (!skuId || qty <= 0) {
        return jsonResponse_({ ok: false, error: 'จำนวนสินค้าไม่ถูกต้อง' });
      }
      if (!mergedQtyBySku[skuId]) {
        mergedQtyBySku[skuId] = 0;
        skuOrder.push(skuId);
      }
      mergedQtyBySku[skuId] += qty;
    }

    const validatedItems = [];
    const stockUpdates = [];
    const uniqueTerms = [];
    const termsSeen = {};

    if (settings.Default_Terms) {
      const dt = String(settings.Default_Terms).trim();
      if (dt) {
        uniqueTerms.push(dt);
        termsSeen[dt] = true;
      }
    }

    for (let i = 0; i < skuOrder.length; i++) {
      const skuId = skuOrder[i];
      const qty = mergedQtyBySku[skuId];
      const entry = catalogBySku[skuId];

      if (!entry || !isTruthy_(entry.data.Is_Active)) {
        return jsonResponse_({
          ok: false,
          error: 'สินค้า ' + skuId + ' ไม่เปิดจำหน่ายในขณะนี้ กรุณารีเฟรชหน้าเว็บ'
        });
      }

      const prod = entry.data;
      const saleMode = String(prod.Sale_Mode || 'PRE_ORDER').trim().toUpperCase();
      const unitPrice = Number(prod.Unit_Price || 0);
      const unitCostSnapshot =
        prod.Unit_Cost === '' || prod.Unit_Cost === null || prod.Unit_Cost === undefined
          ? ''
          : Number(prod.Unit_Cost);
      const currentStock = Number(prod.Stock_Qty || 0);

      if (saleMode === 'IN_STOCK') {
        if (currentStock < qty) {
          return jsonResponse_({
            ok: false,
            error:
              'สินค้าพร้อมส่ง ' +
              prod.Product_Name +
              ' (' +
              prod.Size_Label +
              ') เหลือเพียง ' +
              currentStock +
              ' ชิ้น'
          });
        }
        stockUpdates.push({
          rowIndex: entry.rowIndex,
          newStock: currentStock - qty
        });
      }

      const lineTotal = unitPrice * qty;

      const pTerms = String(prod.Product_Terms || '').trim();
      if (pTerms && !termsSeen[pTerms]) {
        uniqueTerms.push(pTerms);
        termsSeen[pTerms] = true;
      }

      // Internal item object (unitCost is strictly internal for 03_Order_Items — NEVER exposed via doGet/doPost)
      validatedItems.push({
        skuId: skuId,
        ipDesignRef: String(prod.IP_Design_Ref || '').trim(),
        productName: String(prod.Product_Name || '').trim(),
        sizeLabel: String(prod.Size_Label || '').trim(),
        saleMode: saleMode,
        qty: qty,
        unitPrice: unitPrice,
        unitCost: unitCostSnapshot,
        lineTotal: lineTotal
      });
    }

    // Server-side Single Source of Truth Recalculation (Formula C)
    const pricing = calculateOrderPricing(validatedItems, settings, isDelivery ? 'DELIVERY' : 'STUDIO_PICKUP');
    const netSubtotal = pricing.netSubtotal;
    const shippingFeeCharged = pricing.shippingFee;
    const grandTotal = pricing.grandTotal;

    // Extract optional UTM attribution fields (v2.3.2)
    const utmSource = String(payload.utm_source || '').trim();
    const utmMedium = String(payload.utm_medium || '').trim();
    const utmCampaign = String(payload.utm_campaign || '').trim();
    const utmContent = String(payload.utm_content || '').trim();

    // Decrement IN_STOCK quantities inside ScriptLock
    if (stockUpdates.length > 0 && catalogHeaderMap.Stock_Qty) {
      for (let i = 0; i < stockUpdates.length; i++) {
        catalogSheet
          .getRange(stockUpdates[i].rowIndex, catalogHeaderMap.Stock_Qty)
          .setValue(stockUpdates[i].newStock);
      }
    }

    // Generate sequential Order_ID and Txn_ID
    const now = new Date();
    const orderSheet = ss.getSheetByName(SHEETS.ORDERS);
    const itemsSheet = ss.getSheetByName(SHEETS.ITEMS);
    const financeSheet = ss.getSheetByName(SHEETS.FINANCE);

    // Auto-create trailing audit/UTM columns AFTER existing columns (never shifts existing schema)
    ensureTrailingHeaders_(orderSheet, [
      'Discount_Amount',
      'Promo_Detail',
      'UTM_Source',
      'UTM_Medium',
      'UTM_Campaign',
      'UTM_Content'
    ]);
    ensureTrailingHeaders_(itemsSheet, ['Unit_Cost_Snapshot']);

    const orderId = generateOrderId_(orderSheet, now);
    const txnId = generateTxnId_(financeSheet, now);
    const batchCode = String(
      settings.Current_Preorder_Batch ||
        settings.Current_Batch_Code ||
        settings.Batch_Code ||
        'BATCH-' + Utilities.formatDate(now, TIMEZONE, 'yyyyMM')
    ).trim();

    const orderDateStr = formatDateTH_(now);
    const transferDateStr = formatDateTH_(payload.transfer_date || now);
    const transferTimeStr = formatTimeTH_(payload.transfer_time || now);

    // Save slip image to Drive (SLIPS_FOLDER_ID) — never write fake '0' if missing
    let slipUrl = 'PENDING_EVIDENCE';
    if (payload.slip_base64) {
      const slipMime = String(payload.slip_mime_type || 'image/jpeg').trim();
      const rawSlipName = String(payload.slip_file_name || '').trim();
      const extMatch = rawSlipName.match(/\.([a-zA-Z0-9]{2,5})$/);
      const slipExt = slipMime === 'image/jpeg' ? 'jpg' : extMatch ? extMatch[1].toLowerCase() : 'jpg';
      slipUrl = saveSlipToDrive_(
        payload.slip_base64,
        slipMime,
        orderId + '_' + txnId + '_slip.' + slipExt
      );
    }

    // 1) Write 02_Orders row FIRST (Subtotal = Net Merchandise Total so Subtotal + Shipping_Fee_Charged === Grand_Total)
    const orderRowIndex = appendRowByHeaders_(orderSheet, {
      Order_ID: orderId,
      Event_Type: 'NEW_ORDER',
      Order_Date: orderDateStr,
      Batch_Code: batchCode,
      Customer_Name: customerName,
      Phone: "'" + phone,
      Email: email,
      Line_ID: lineId || '-',
      Camp_Group_Note: campGroupNote || '-',
      Fulfillment_Type: fulfillmentLabel,
      Shipping_Address: shippingAddress,
      Subtotal: netSubtotal,
      Shipping_Fee_Charged: shippingFeeCharged,
      Grand_Total: grandTotal,
      Production_Lock: 'UNLOCKED',
      Order_Doc_PDF_URL: '',
      Email1_Status: 'PENDING',
      Tracking_No: '',
      Data_Status: 'ACTIVE',
      Evidence_URL: slipUrl,
      Owner: 'STOREFRONT_WEBAPP',
      Version: 1,
      Acceptance_Status: 'ACCEPTED',
      Discount_Amount: pricing.discountAmount,
      Promo_Detail: pricing.promoDetail,
      UTM_Source: utmSource,
      UTM_Medium: utmMedium,
      UTM_Campaign: utmCampaign,
      UTM_Content: utmContent
    });

    // 2) Write 03_Order_Items rows (STRICTLY clean SKU rows ONLY — trailing Unit_Cost_Snapshot is internal-only)
    for (let i = 0; i < validatedItems.length; i++) {
      const it = validatedItems[i];
      const itemRowId = orderId + '-I' + padNumber_(i + 1, 2);
      appendRowByHeaders_(itemsSheet, {
        Item_Row_ID: itemRowId,
        Order_ID: orderId,
        SKU_ID: it.skuId,
        Product_Name_Snapshot: it.productName,
        Size_Snapshot: it.sizeLabel,
        Qty: it.qty,
        Unit_Price_Snapshot: it.unitPrice,
        Line_Total: it.lineTotal,
        Item_Status: 'ACTIVE',
        Finance_Verified_Mirror: false,
        Version: 1,
        Unit_Cost_Snapshot: it.unitCost
      });
    }

    // 3) Write 04_Finance_Verification row (UNVERIFIED, blank Verified_Amount — never fake 0)
    appendRowByHeaders_(financeSheet, {
      Txn_ID: txnId,
      Order_ID: orderId,
      Event_Type: 'INITIAL_PAYMENT',
      Reported_Amount: grandTotal,
      Transfer_Date: transferDateStr,
      Transfer_Time: transferTimeStr,
      Slip_Evidence_URL: slipUrl,
      Finance_Status: 'UNVERIFIED',
      Verified_Amount: '',
      Verified_By: '',
      Verified_At: '',
      Receipt_PDF_URL: '',
      Email2_Status: 'PENDING',
      Finance_Notes: '',
      Data_Status: 'ACTIVE',
      Owner: 'STOREFRONT_WEBAPP',
      Version: 1,
      Acceptance_Status: 'PENDING_VERIFICATION'
    });

    // Ensure all Sheet writes are committed before PDF/Email
    SpreadsheetApp.flush();

    // 4) Generate Template 01 PDF
    const combinedTerms = uniqueTerms.join('\n\n') || '-';
    const template01Placeholders = buildTemplate01Placeholders_({
      orderId: orderId,
      orderDateStr: orderDateStr,
      batchCode: batchCode,
      version: '1',
      customerName: customerName,
      phone: phone,
      email: email,
      lineId: lineId || '-',
      fulfillmentLabel: fulfillmentLabel,
      campGroupNote: campGroupNote || '-',
      shippingAddress: shippingAddress,
      items: validatedItems,
      pricing: pricing,
      txnId: txnId,
      transferDateStr: transferDateStr,
      transferTimeStr: transferTimeStr,
      combinedTerms: combinedTerms,
      catalogBySku: catalogBySku
    });
    const orderPdfFilename = buildOrderConfirmationFilename_(orderId);
    let orderPdfFile = null;
    let orderPdfUrl = '';

    try {
      const props = PropertiesService.getScriptProperties();
      const template01Id = props.getProperty('TEMPLATE_01_ID');
      if (template01Id) {
        orderPdfFile = generatePdfFromTemplate_(
          template01Id,
          orderPdfFilename,
          template01Placeholders
        );
        orderPdfUrl = orderPdfFile.getUrl();
        updateRowFields_(orderSheet, orderRowIndex, { Order_Doc_PDF_URL: orderPdfUrl });
      }
    } catch (pdfErr) {
      Logger.log('Template 01 PDF generation error: ' + pdfErr.message);
      updateRowFields_(orderSheet, orderRowIndex, { Order_Doc_PDF_URL: 'PENDING_EVIDENCE' });
    }

    SpreadsheetApp.flush();

    // 5) Send Email 1 with Gmail Free Quota Protection
    let email1Status = 'QUEUED_QUOTA';
    if (canSendEmailSafely_(settings)) {
      try {
        sendOrderConfirmationEmail_(
          email,
          customerName,
          orderId,
          grandTotal,
          transferDateStr,
          transferTimeStr,
          orderPdfFile
        );
        email1Status = 'SENT';
      } catch (mailErr) {
        Logger.log('Email 1 send error: ' + mailErr.message);
        email1Status = 'QUEUED_QUOTA';
      }
    }

    updateRowFields_(orderSheet, orderRowIndex, { Email1_Status: email1Status });
    SpreadsheetApp.flush();

    // v2.3.2: NEVER return order_pdf_url (Google Drive link) or Unit_Cost in public doPost response
    return jsonResponse_({
      ok: true,
      order_id: orderId,
      txn_id: txnId,
      status: 'UNVERIFIED',
      gross_subtotal: pricing.grossSubtotal,
      discount_amount: pricing.discountAmount,
      qualifying_qty: pricing.qualifyingQty,
      promo_label: pricing.discountAmount > 0 ? FAMILY_SET_DISCOUNT_LABEL : '',
      promo_detail: pricing.promoDetail,
      subtotal: netSubtotal,
      shipping_fee: shippingFeeCharged,
      grand_total: grandTotal,
      pdf_delivery_channel: 'EMAIL',
      email_status: email1Status
    });
  } catch (err) {
    return jsonResponse_({
      ok: false,
      error: 'ไม่สามารถบันทึกคำสั่งซื้อได้: ' + err.message
    });
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// 4. CUSTOM MENU ACTION 1: VERIFIED RECEIPTS (TEMPLATE 02 + EMAIL 2)
// ============================================================================

function processVerifiedReceipts() {
  const ui = getSafeUi_();
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
  } catch (err) {
    notifyUi_(ui, 'ระบบกำลังทำงานอื่นอยู่ กรุณาลองใหม่อีกครั้ง');
    return;
  }

  let processedCount = 0;
  let sentCount = 0;
  let queuedCount = 0;
  const skippedNotes = [];

  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const settings = readSettingsMap_(ss);
    const financeSheet = ss.getSheetByName(SHEETS.FINANCE);
    const orderSheet = ss.getSheetByName(SHEETS.ORDERS);
    const itemsSheet = ss.getSheetByName(SHEETS.ITEMS);
    const catalogSheet = ss.getSheetByName(SHEETS.CATALOG);

    const financeRows = readSheetObjects_(financeSheet);
    const ordersById = indexRowsByKey_(readSheetObjects_(orderSheet), 'Order_ID');
    const allItems = readSheetObjects_(itemsSheet);
    const catalogBySku = indexRowsByKey_(readSheetObjects_(catalogSheet), 'SKU_ID');

    const template02Id = PropertiesService.getScriptProperties().getProperty('TEMPLATE_02_ID');
    if (!template02Id) {
      notifyUi_(ui, 'กรุณาตั้งค่า Script Property ชื่อ TEMPLATE_02_ID ก่อนใช้งาน');
      return;
    }

    const activeUser = Session.getActiveUser().getEmail() || 'FINANCE_ADMIN';

    // Track already-issued receipt count per order so multi-transaction orders never collide
    const issuedReceiptCountByOrder = {};
    for (let k = 0; k < financeRows.length; k++) {
      const r = financeRows[k].data;
      const oid = String(r.Order_ID || '').trim();
      const existingUrl = String(r.Receipt_PDF_URL || '').trim();
      if (oid && existingUrl) {
        issuedReceiptCountByOrder[oid] = (issuedReceiptCountByOrder[oid] || 0) + 1;
      }
    }

    for (let i = 0; i < financeRows.length; i++) {
      const finEntry = financeRows[i];
      const fin = finEntry.data;

      const finStatus = String(fin.Finance_Status || '').trim().toUpperCase();
      const email2Status = String(fin.Email2_Status || '').trim().toUpperCase();

      if (finStatus !== 'VERIFIED') continue;
      if (email2Status !== '' && email2Status !== 'PENDING') continue;

      const orderId = String(fin.Order_ID || '').trim();
      const txnId = String(fin.Txn_ID || '').trim();
      const orderEntry = ordersById[orderId];

      if (!orderEntry) {
        skippedNotes.push(txnId + ': ไม่พบคำสั่งซื้อ ' + orderId);
        continue;
      }

      // Never assume fake 0 if Verified_Amount is missing
      if (fin.Verified_Amount === '' || fin.Verified_Amount === null || fin.Verified_Amount === undefined) {
        skippedNotes.push(txnId + ': ยังไม่ได้กรอก Verified_Amount');
        continue;
      }

      const verifiedAmount = Number(fin.Verified_Amount);
      const verifiedBy = String(fin.Verified_By || '').trim() || activeUser;
      const verifiedAtStr = fin.Verified_At
        ? formatDateTimeTH_(fin.Verified_At)
        : formatDateTimeTH_(new Date());
      const transferDateStr = formatDateTH_(fin.Transfer_Date);
      const transferTimeStr = formatTimeTH_(fin.Transfer_Time);

      const order = orderEntry.data;

      // Collect ACTIVE items for this order & set Finance_Verified_Mirror = TRUE
      const orderActiveItems = [];
      let grossItemsSum = 0;
      for (let j = 0; j < allItems.length; j++) {
        const itEntry = allItems[j];
        if (
          String(itEntry.data.Order_ID || '').trim() === orderId &&
          String(itEntry.data.Item_Status || '').trim().toUpperCase() === 'ACTIVE'
        ) {
          updateRowFields_(itemsSheet, itEntry.rowIndex, { Finance_Verified_Mirror: true });
          const lt = Number(itEntry.data.Line_Total || 0);
          grossItemsSum += lt;
          const skuKey = String(itEntry.data.SKU_ID || '').trim();
          const catEntry = catalogBySku[skuKey];
          orderActiveItems.push({
            skuId: skuKey,
            ipDesignRef: catEntry ? String(catEntry.data.IP_Design_Ref || '').trim() : '',
            productName: String(itEntry.data.Product_Name_Snapshot || ''),
            sizeLabel: String(itEntry.data.Size_Snapshot || ''),
            qty: Number(itEntry.data.Qty || 0),
            unitPrice: Number(itEntry.data.Unit_Price_Snapshot || 0),
            lineTotal: lt
          });
        }
      }

      const combinedTerms = collectTermsForItems_(orderActiveItems, catalogBySku, settings);
      const versionStr = String(fin.Version || order.Version || 1);

      // Determine receipt sequence for this order without double-counting if re-run on same row
      const priorCount = issuedReceiptCountByOrder[orderId] || 0;
      const hasOwnReceiptUrl = Boolean(String(fin.Receipt_PDF_URL || '').trim());
      const receiptSeq = hasOwnReceiptUrl ? Math.max(1, priorCount) : priorCount + 1;
      if (!hasOwnReceiptUrl) {
        issuedReceiptCountByOrder[orderId] = receiptSeq;
      }
      const receiptFilename = buildPaymentReceiptFilename_(orderId, receiptSeq);

      // Build Template 02 placeholders using READ-ONLY real status mapping (NEVER mutates 02_Orders)
      const template02Placeholders = buildTemplate02Placeholders_({
        txnId: txnId,
        orderId: orderId,
        order: order,
        financeRow: fin,
        items: orderActiveItems,
        grossItemsSum: grossItemsSum,
        verifiedAmount: verifiedAmount,
        verifiedBy: verifiedBy,
        verifiedAtStr: verifiedAtStr,
        transferDateStr: transferDateStr,
        transferTimeStr: transferTimeStr,
        versionStr: versionStr,
        combinedTerms: combinedTerms,
        settings: settings,
        catalogBySku: catalogBySku
      });

      // Generate Template 02 Receipt PDF
      const receiptPdfFile = generatePdfFromTemplate_(
        template02Id,
        receiptFilename,
        template02Placeholders
      );

      const receiptUrl = receiptPdfFile.getUrl();

      // Save Finance Sheet updates FIRST before emailing (sync Acceptance_Status = ACCEPTED in 04_Finance_Verification; NEVER mutate 02_Orders)
      updateRowFields_(financeSheet, finEntry.rowIndex, {
        Verified_By: verifiedBy,
        Verified_At: verifiedAtStr,
        Receipt_PDF_URL: receiptUrl,
        Acceptance_Status: 'ACCEPTED'
      });
      SpreadsheetApp.flush();

      // Send Email 2 respecting Gmail quota
      let nextEmailStatus = 'QUEUED_QUOTA';
      if (canSendEmailSafely_(settings)) {
        try {
          sendVerifiedReceiptEmail_(
            String(order.Email || '').trim(),
            String(order.Customer_Name || ''),
            orderId,
            txnId,
            verifiedAmount,
            verifiedAtStr,
            receiptPdfFile
          );
          nextEmailStatus = 'SENT';
          sentCount++;
        } catch (mailErr) {
          Logger.log('Email 2 error (' + txnId + '): ' + mailErr.message);
          nextEmailStatus = 'QUEUED_QUOTA';
          queuedCount++;
        }
      } else {
        queuedCount++;
      }

      updateRowFields_(financeSheet, finEntry.rowIndex, { Email2_Status: nextEmailStatus });
      SpreadsheetApp.flush();
      processedCount++;
    }

    let summary =
      'ดำเนินการรับรองยอดและออกใบเสร็จเรียบร้อยแล้ว\n\n' +
      '- ออกใบเสร็จทั้งหมด: ' + processedCount + ' รายการ\n' +
      '- ส่งอีเมลสำเร็จ: ' + sentCount + ' ฉบับ\n' +
      '- ค้างคิวรอโควตาอีเมล (QUEUED_QUOTA): ' + queuedCount + ' ฉบับ\n' +
      '- โควตาอีเมลคงเหลือวันนี้: ' + MailApp.getRemainingDailyQuota() + ' ฉบับ';

    if (skippedNotes.length > 0) {
      summary += '\n\nรายการที่ข้าม:\n• ' + skippedNotes.join('\n• ');
    }

    notifyUi_(ui, summary);
  } catch (err) {
    notifyUi_(ui, 'เกิดข้อผิดพลาด: ' + err.message);
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// 5. CUSTOM MENU ACTION 2: PROCESS REVISIONS (TEMPLATE 03 + REVISED EMAIL)
// ============================================================================

/**
 * Pure Partial Revision Split Helper (v2.3.2)
 * When oldQtyRequested < existingActiveQty, keeps the unchanged remainder as a split ACTIVE row
 * alongside the newly revised SKU row so no quantities are lost.
 */
function computePartialRevisionSplit_(params) {
  const p = params || {};
  const existingQty = Math.floor(Number(p.existingActiveQty || 0));
  const requestedOldQty = Math.floor(Number(p.oldQtyRequested || 0));
  const revisedOldQty = requestedOldQty > 0 ? requestedOldQty : existingQty;
  const newQty = Math.floor(Number(p.newQty || 0));

  if (existingQty <= 0 || revisedOldQty <= 0 || revisedOldQty > existingQty || newQty <= 0) {
    return {
      ok: false,
      error:
        'จำนวน Old_Qty (' +
        revisedOldQty +
        ') ไม่ถูกต้องหรือมากกว่าจำนวนสินค้าที่มีอยู่ (' +
        existingQty +
        ')'
    };
  }

  const remainingOldQty = existingQty - revisedOldQty;
  const oldUnitPrice = Number(p.oldUnitPrice || 0);
  const newUnitPrice = Number(p.newUnitPrice || 0);
  const oldUnitCost =
    p.oldUnitCost === '' || p.oldUnitCost === null || p.oldUnitCost === undefined
      ? ''
      : Number(p.oldUnitCost);
  const newUnitCost =
    p.newUnitCost === '' || p.newUnitCost === null || p.newUnitCost === undefined
      ? ''
      : Number(p.newUnitCost);

  let seq = Number(p.nextSeqStart || 1);
  const rowsToAppend = [];

  if (remainingOldQty > 0) {
    rowsToAppend.push({
      isRemainderSplit: true,
      Item_Row_ID: p.orderId + '-V' + p.newVersion + '-I' + padNumber_(seq++, 2),
      Order_ID: p.orderId,
      SKU_ID: p.oldSkuId,
      Product_Name_Snapshot: String(p.oldProductName || '').trim(),
      Size_Snapshot: String(p.oldSizeLabel || '').trim(),
      Qty: remainingOldQty,
      Unit_Price_Snapshot: oldUnitPrice,
      Line_Total: oldUnitPrice * remainingOldQty,
      Item_Status: 'ACTIVE',
      Finance_Verified_Mirror: Boolean(p.oldFinanceVerified),
      Version: p.newVersion,
      Unit_Cost_Snapshot: oldUnitCost
    });
  }

  const newItemRowId = p.orderId + '-V' + p.newVersion + '-I' + padNumber_(seq++, 2);
  rowsToAppend.push({
    isRemainderSplit: false,
    Item_Row_ID: newItemRowId,
    Order_ID: p.orderId,
    SKU_ID: p.newSkuId,
    Product_Name_Snapshot: String(p.newProductName || '').trim(),
    Size_Snapshot: String(p.newSizeLabel || '').trim(),
    Qty: newQty,
    Unit_Price_Snapshot: newUnitPrice,
    Line_Total: newUnitPrice * newQty,
    Item_Status: 'ACTIVE',
    Finance_Verified_Mirror: false,
    Version: p.newVersion,
    Unit_Cost_Snapshot: newUnitCost
  });

  return {
    ok: true,
    revisedOldQty: revisedOldQty,
    remainingOldQty: remainingOldQty,
    isPartialSplit: remainingOldQty > 0,
    newItemRowId: newItemRowId,
    rowsToAppend: rowsToAppend
  };
}

function processOrderRevision() {
  return processRevisions();
}

function processRevisions() {
  const ui = getSafeUi_();
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
  } catch (err) {
    notifyUi_(ui, 'ระบบกำลังทำงานอื่นอยู่ กรุณาลองใหม่อีกครั้ง');
    return;
  }

  let processedCount = 0;
  let sentCount = 0;
  let queuedCount = 0;
  const abortedNotes = [];

  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const settings = readSettingsMap_(ss);
    const revSheet = ss.getSheetByName(SHEETS.REVISIONS);
    const orderSheet = ss.getSheetByName(SHEETS.ORDERS);
    const itemsSheet = ss.getSheetByName(SHEETS.ITEMS);
    const financeSheet = ss.getSheetByName(SHEETS.FINANCE);
    const catalogSheet = ss.getSheetByName(SHEETS.CATALOG);

    const template03Id = PropertiesService.getScriptProperties().getProperty('TEMPLATE_03_ID');
    if (!template03Id) {
      notifyUi_(ui, 'กรุณาตั้งค่า Script Property ชื่อ TEMPLATE_03_ID ก่อนใช้งาน');
      return;
    }

    ensureTrailingHeaders_(orderSheet, ['Discount_Amount', 'Promo_Detail']);
    ensureTrailingHeaders_(itemsSheet, ['Unit_Cost_Snapshot']);

    const revRows = readSheetObjects_(revSheet);
    const catalogHeaderMap = getHeaderMap_(catalogSheet);
    const activeUser = Session.getActiveUser().getEmail() || 'REVISION_ADMIN';

    for (let i = 0; i < revRows.length; i++) {
      const revEntry = revRows[i];
      const rev = revEntry.data;

      const orderId = String(rev.Order_ID || '').trim();
      const existingPdf = String(rev.Revised_PDF_URL || '').trim();
      if (!orderId || existingPdf !== '') continue;

      // Refresh lookup tables on each revision so chained revisions stay accurate
      const ordersById = indexRowsByKey_(readSheetObjects_(orderSheet), 'Order_ID');
      const catalogBySku = indexRowsByKey_(readSheetObjects_(catalogSheet), 'SKU_ID');
      const allItems = readSheetObjects_(itemsSheet);

      const orderEntry = ordersById[orderId];
      if (!orderEntry) {
        abortedNotes.push((rev.Rev_ID || 'Row ' + revEntry.rowIndex) + ': ไม่พบคำสั่งซื้อ ' + orderId);
        continue;
      }

      const order = orderEntry.data;
      const prodLock = String(order.Production_Lock || '').trim().toUpperCase();
      if (prodLock === 'LOCKED') {
        updateRowFields_(revSheet, revEntry.rowIndex, {
          Acceptance_Status: 'ABORTED_PRODUCTION_LOCKED'
        });
        abortedNotes.push(
          (rev.Rev_ID || orderId) + ': ยกเลิกอัตโนมัติเนื่องจาก Production_Lock = LOCKED'
        );
        continue;
      }

      const revId = String(rev.Rev_ID || '').trim() || generateRevId_(revSheet, new Date());
      const oldSkuId = String(rev.Old_SKU || '').trim();
      const newSkuId = String(rev.New_SKU || '').trim();
      const oldQty = Number(rev.Old_Qty || 0);
      const newQty = Number(rev.New_Qty || 0);
      const reason = String(rev.Reason || '').trim() || '-';
      const editedBy = String(rev.Edited_By || '').trim() || activeUser;
      const revisedAtStr = rev.Requested_At
        ? formatDateTimeTH_(rev.Requested_At)
        : formatDateTimeTH_(new Date());

      const newCatalogEntry = catalogBySku[newSkuId];
      if (!newCatalogEntry || newQty <= 0) {
        abortedNotes.push(revId + ': ไม่พบ New_SKU (' + newSkuId + ') หรือ New_Qty ไม่ถูกต้อง');
        continue;
      }

      // Find matching ACTIVE old item row in 03_Order_Items
      let oldItemEntry = null;
      for (let j = 0; j < allItems.length; j++) {
        const it = allItems[j];
        if (
          String(it.data.Order_ID || '').trim() === orderId &&
          String(it.data.SKU_ID || '').trim() === oldSkuId &&
          String(it.data.Item_Status || '').trim().toUpperCase() === 'ACTIVE'
        ) {
          oldItemEntry = it;
          break;
        }
      }

      if (!oldItemEntry) {
        abortedNotes.push(revId + ': ไม่พบรายการ ACTIVE ของ Old_SKU (' + oldSkuId + ') ในคำสั่งซื้อ ' + orderId);
        continue;
      }

      // Compute Partial Revision Split (validates oldQty <= existingActiveQty)
      const oldCatalogEntry = catalogBySku[oldSkuId];
      const newProd = newCatalogEntry.data;
      const oldGrandTotal = Number(order.Grand_Total || 0);
      const newVersion = Number(order.Version || 1) + 1;

      const existingOldCost =
        oldItemEntry.data.Unit_Cost_Snapshot !== '' &&
        oldItemEntry.data.Unit_Cost_Snapshot !== null &&
        oldItemEntry.data.Unit_Cost_Snapshot !== undefined
          ? oldItemEntry.data.Unit_Cost_Snapshot
          : oldCatalogEntry
          ? oldCatalogEntry.data.Unit_Cost
          : '';

      const splitPlan = computePartialRevisionSplit_({
        orderId: orderId,
        newVersion: newVersion,
        nextSeqStart: allItems.length + 1,
        existingActiveQty: Number(oldItemEntry.data.Qty || 0),
        oldQtyRequested: oldQty,
        oldSkuId: oldSkuId,
        oldProductName:
          String(oldItemEntry.data.Product_Name_Snapshot || '').trim() ||
          (oldCatalogEntry ? String(oldCatalogEntry.data.Product_Name || '').trim() : ''),
        oldSizeLabel:
          String(oldItemEntry.data.Size_Snapshot || '').trim() ||
          (oldCatalogEntry ? String(oldCatalogEntry.data.Size_Label || '').trim() : ''),
        oldUnitPrice: Number(oldItemEntry.data.Unit_Price_Snapshot || 0),
        oldUnitCost: existingOldCost,
        oldFinanceVerified: isTruthy_(oldItemEntry.data.Finance_Verified_Mirror),
        newSkuId: newSkuId,
        newProductName: String(newProd.Product_Name || '').trim(),
        newSizeLabel: String(newProd.Size_Label || '').trim(),
        newQty: newQty,
        newUnitPrice: Number(newProd.Unit_Price || 0),
        newUnitCost: newProd.Unit_Cost
      });

      if (!splitPlan.ok) {
        abortedNotes.push(revId + ': ' + splitPlan.error);
        continue;
      }

      const oldItemQtyActual = splitPlan.revisedOldQty;
      const newSaleMode = String(newProd.Sale_Mode || 'PRE_ORDER').trim().toUpperCase();

      // Stock adjustment for IN_STOCK items (restore ONLY revisedOldQty, verify & deduct newQty)
      if (newSaleMode === 'IN_STOCK') {
        let availableNewStock = Number(newProd.Stock_Qty || 0);
        if (oldSkuId === newSkuId) {
          availableNewStock += oldItemQtyActual;
        }
        if (availableNewStock < newQty) {
          abortedNotes.push(revId + ': สต็อกพร้อมส่งของ ' + newSkuId + ' ไม่เพียงพอ');
          continue;
        }
      }

      // Apply stock updates
      if (
        oldCatalogEntry &&
        String(oldCatalogEntry.data.Sale_Mode || '').trim().toUpperCase() === 'IN_STOCK' &&
        catalogHeaderMap.Stock_Qty
      ) {
        const restoredStock = Number(oldCatalogEntry.data.Stock_Qty || 0) + oldItemQtyActual;
        catalogSheet
          .getRange(oldCatalogEntry.rowIndex, catalogHeaderMap.Stock_Qty)
          .setValue(restoredStock);
        oldCatalogEntry.data.Stock_Qty = restoredStock;
      }

      if (newSaleMode === 'IN_STOCK' && catalogHeaderMap.Stock_Qty) {
        const currentNewStock = Number(newCatalogEntry.data.Stock_Qty || 0);
        const updatedNewStock = currentNewStock - newQty;
        catalogSheet
          .getRange(newCatalogEntry.rowIndex, catalogHeaderMap.Stock_Qty)
          .setValue(updatedNewStock);
      }

      // 1) Mark old item REVISED & append split remainder (if partial) + new ACTIVE item in 03_Order_Items
      updateRowFields_(itemsSheet, oldItemEntry.rowIndex, { Item_Status: 'REVISED' });

      const newItemRowId = splitPlan.newItemRowId;
      for (let r = 0; r < splitPlan.rowsToAppend.length; r++) {
        const rowSpec = splitPlan.rowsToAppend[r];
        appendRowByHeaders_(itemsSheet, {
          Item_Row_ID: rowSpec.Item_Row_ID,
          Order_ID: rowSpec.Order_ID,
          SKU_ID: rowSpec.SKU_ID,
          Product_Name_Snapshot: rowSpec.Product_Name_Snapshot,
          Size_Snapshot: rowSpec.Size_Snapshot,
          Qty: rowSpec.Qty,
          Unit_Price_Snapshot: rowSpec.Unit_Price_Snapshot,
          Line_Total: rowSpec.Line_Total,
          Item_Status: rowSpec.Item_Status,
          Finance_Verified_Mirror: rowSpec.Finance_Verified_Mirror,
          Version: rowSpec.Version,
          Unit_Cost_Snapshot: rowSpec.Unit_Cost_Snapshot
        });
      }

      // 2) Recalculate active items, bundle discount, net subtotal, shipping, grand total via calculateOrderPricing()
      const refreshedItems = readSheetObjects_(itemsSheet);
      const activeItemsForOrder = [];

      for (let j = 0; j < refreshedItems.length; j++) {
        const it = refreshedItems[j].data;
        if (
          String(it.Order_ID || '').trim() === orderId &&
          String(it.Item_Status || '').trim().toUpperCase() === 'ACTIVE'
        ) {
          const skuKey = String(it.SKU_ID || '').trim();
          const catEntry = catalogBySku[skuKey];
          activeItemsForOrder.push({
            skuId: skuKey,
            ipDesignRef: catEntry ? String(catEntry.data.IP_Design_Ref || '').trim() : '',
            productName: String(it.Product_Name_Snapshot || ''),
            sizeLabel: String(it.Size_Snapshot || ''),
            qty: Number(it.Qty || 0),
            unitPrice: Number(it.Unit_Price_Snapshot || 0),
            lineTotal: Number(it.Line_Total || 0)
          });
        }
      }

      const revPricing = calculateOrderPricing(
        activeItemsForOrder,
        settings,
        String(order.Fulfillment_Type || '')
      );
      const newNetSubtotal = revPricing.netSubtotal;
      const newShippingFee = revPricing.shippingFee;
      const newGrandTotal = revPricing.grandTotal;
      const priceDiff = newGrandTotal - oldGrandTotal;

      // Update 02_Orders (Subtotal = Net Merchandise Total; trailing Discount_Amount & Promo_Detail updated)
      updateRowFields_(orderSheet, orderEntry.rowIndex, {
        Subtotal: newNetSubtotal,
        Shipping_Fee_Charged: newShippingFee,
        Grand_Total: newGrandTotal,
        Version: newVersion,
        Discount_Amount: revPricing.discountAmount,
        Promo_Detail: revPricing.promoDetail
      });

      // 3) If Price_Diff != 0, log TOPUP_DIFF or REFUND in 04_Finance_Verification
      let financeTxnRef = '-';
      if (priceDiff !== 0) {
        const diffTxnId = generateTxnId_(financeSheet, new Date());
        const diffEventType = priceDiff > 0 ? 'TOPUP_DIFF' : 'REFUND';
        financeTxnRef = diffTxnId;

        appendRowByHeaders_(financeSheet, {
          Txn_ID: diffTxnId,
          Order_ID: orderId,
          Event_Type: diffEventType,
          Reported_Amount: priceDiff,
          Transfer_Date: '',
          Transfer_Time: '',
          Slip_Evidence_URL: 'PENDING_EVIDENCE',
          Finance_Status: 'UNVERIFIED',
          Verified_Amount: '',
          Verified_By: '',
          Verified_At: '',
          Receipt_PDF_URL: '',
          Email2_Status: 'PENDING',
          Finance_Notes: 'ส่วนต่างจากการแก้ไขคำสั่งซื้อ ' + revId + ' (' + reason + ')',
          Data_Status: 'ACTIVE',
          Owner: editedBy,
          Version: newVersion,
          Acceptance_Status: 'PENDING_VERIFICATION'
        });
      } else {
        // Carry over Finance_Verified_Mirror if old item was already verified and no price diff
        if (isTruthy_(oldItemEntry.data.Finance_Verified_Mirror)) {
          for (let j = 0; j < refreshedItems.length; j++) {
            if (String(refreshedItems[j].data.Item_Row_ID || '') === newItemRowId) {
              updateRowFields_(itemsSheet, refreshedItems[j].rowIndex, {
                Finance_Verified_Mirror: true
              });
              break;
            }
          }
        }
      }

      // 4) Generate Template 03 Revised PDF
      const combinedTerms = collectTermsForItems_(activeItemsForOrder, catalogBySku, settings);
      const oldItemDisplay = formatCustomerItemDisplay_(
        {
          skuId: oldSkuId,
          ipDesignRef: oldCatalogEntry ? String(oldCatalogEntry.data.IP_Design_Ref || '').trim() : '',
          productName:
            (oldCatalogEntry && oldCatalogEntry.data.Product_Name) ||
            oldItemEntry.data.Product_Name_Snapshot ||
            '',
          sizeLabel:
            (oldCatalogEntry && oldCatalogEntry.data.Size_Label) ||
            oldItemEntry.data.Size_Snapshot ||
            ''
        },
        oldCatalogEntry ? oldCatalogEntry.data : null
      );
      const newItemDisplay = formatCustomerItemDisplay_(
        {
          skuId: newSkuId,
          ipDesignRef: String(newProd.IP_Design_Ref || '').trim(),
          productName: String(newProd.Product_Name || '').trim(),
          sizeLabel: String(newProd.Size_Label || '').trim()
        },
        newProd
      );
      const revisedPdfFilename = buildRevisedOrderFilename_(orderId, newVersion);
      const template03Placeholders = buildTemplate03Placeholders_({
        newVersion: newVersion,
        revId: revId,
        orderId: orderId,
        revisedAtStr: revisedAtStr,
        editedBy: editedBy,
        order: order,
        oldItemDisplay: oldItemDisplay,
        oldQty: oldItemQtyActual,
        newItemDisplay: newItemDisplay,
        newQty: newQty,
        reason: reason,
        priceDiff: priceDiff,
        financeTxnRef: financeTxnRef,
        items: activeItemsForOrder,
        revPricing: revPricing,
        combinedTerms: combinedTerms,
        catalogBySku: catalogBySku
      });

      const revisedPdfFile = generatePdfFromTemplate_(
        template03Id,
        revisedPdfFilename,
        template03Placeholders
      );

      const revisedPdfUrl = revisedPdfFile.getUrl();

      // Persist Revision Log updates FIRST before emailing
      updateRowFields_(revSheet, revEntry.rowIndex, {
        Rev_ID: revId,
        Old_Qty: oldItemQtyActual,
        Price_Diff: priceDiff,
        Requested_At: revisedAtStr,
        Edited_By: editedBy,
        New_Version: newVersion,
        Revised_PDF_URL: revisedPdfUrl,
        Finance_Txn_Ref: financeTxnRef,
        Acceptance_Status: 'PROCESSED'
      });
      SpreadsheetApp.flush();

      // 5) Send Revised Confirmation Email respecting quota
      let revMailStatus = 'QUEUED_QUOTA';
      if (canSendEmailSafely_(settings)) {
        try {
          sendRevisionEmail_(
            String(order.Email || '').trim(),
            String(order.Customer_Name || ''),
            orderId,
            revId,
            newVersion,
            priceDiff,
            revisedPdfFile
          );
          revMailStatus = 'EMAIL_SENT';
          sentCount++;
        } catch (mailErr) {
          Logger.log('Revision email error (' + revId + '): ' + mailErr.message);
          revMailStatus = 'QUEUED_QUOTA';
          queuedCount++;
        }
      } else {
        queuedCount++;
      }

      updateRowFields_(revSheet, revEntry.rowIndex, { Data_Status: revMailStatus });
      SpreadsheetApp.flush();
      processedCount++;
    }

    let summary =
      'ดำเนินการแก้ไขคำสั่งซื้อเรียบร้อยแล้ว\n\n' +
      '- ออกใบยืนยันฉบับแก้ไข: ' + processedCount + ' รายการ\n' +
      '- ส่งอีเมลสำเร็จ: ' + sentCount + ' ฉบับ\n' +
      '- ค้างคิวรอโควตาอีเมล (QUEUED_QUOTA): ' + queuedCount + ' ฉบับ\n' +
      '- โควตาอีเมลคงเหลือวันนี้: ' + MailApp.getRemainingDailyQuota() + ' ฉบับ';

    if (abortedNotes.length > 0) {
      summary += '\n\nรายการที่ยกเลิก/ข้าม:\n• ' + abortedNotes.join('\n• ');
    }

    notifyUi_(ui, summary);
  } catch (err) {
    notifyUi_(ui, 'เกิดข้อผิดพลาด: ' + err.message);
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// 6. CUSTOM MENU ACTION 3: RETRY QUEUED EMAILS (QUOTA-SAFE)
// ============================================================================

function retryQueuedEmails() {
  const ui = getSafeUi_();
  const lock = LockService.getScriptLock();
  try {
    lock.waitLock(30000);
  } catch (err) {
    notifyUi_(ui, 'ระบบกำลังทำงานอื่นอยู่ กรุณาลองใหม่อีกครั้ง');
    return;
  }

  let sentCount = 0;
  let stillQueued = 0;

  try {
    const ss = SpreadsheetApp.getActiveSpreadsheet();
    const settings = readSettingsMap_(ss);

    const orderSheet = ss.getSheetByName(SHEETS.ORDERS);
    const financeSheet = ss.getSheetByName(SHEETS.FINANCE);
    const revSheet = ss.getSheetByName(SHEETS.REVISIONS);

    const orderRows = readSheetObjects_(orderSheet);
    const ordersById = indexRowsByKey_(orderRows, 'Order_ID');

    // A) Retry Email 1 (02_Orders: Email1_Status === 'QUEUED_QUOTA')
    for (let i = 0; i < orderRows.length; i++) {
      const entry = orderRows[i];
      const row = entry.data;
      if (String(row.Email1_Status || '').trim().toUpperCase() !== 'QUEUED_QUOTA') continue;

      if (!canSendEmailSafely_(settings)) {
        stillQueued++;
        continue;
      }

      const pdfFile = getDriveFileFromUrl_(row.Order_Doc_PDF_URL);
      try {
        sendOrderConfirmationEmail_(
          String(row.Email || '').trim(),
          String(row.Customer_Name || ''),
          String(row.Order_ID || ''),
          Number(row.Grand_Total || 0),
          formatDateTH_(row.Order_Date),
          '',
          pdfFile
        );
        updateRowFields_(orderSheet, entry.rowIndex, { Email1_Status: 'SENT' });
        sentCount++;
      } catch (err) {
        Logger.log('Retry Email 1 failed: ' + err.message);
        stillQueued++;
      }
    }

    // B) Retry Email 2 (04_Finance_Verification: Email2_Status === 'QUEUED_QUOTA')
    const financeRows = readSheetObjects_(financeSheet);
    for (let i = 0; i < financeRows.length; i++) {
      const entry = financeRows[i];
      const fin = entry.data;
      if (String(fin.Email2_Status || '').trim().toUpperCase() !== 'QUEUED_QUOTA') continue;

      if (!canSendEmailSafely_(settings)) {
        stillQueued++;
        continue;
      }

      const orderEntry = ordersById[String(fin.Order_ID || '').trim()];
      if (!orderEntry) continue;

      const order = orderEntry.data;
      const pdfFile = getDriveFileFromUrl_(fin.Receipt_PDF_URL);
      try {
        sendVerifiedReceiptEmail_(
          String(order.Email || '').trim(),
          String(order.Customer_Name || ''),
          String(order.Order_ID || ''),
          String(fin.Txn_ID || ''),
          Number(fin.Verified_Amount || 0),
          formatDateTimeTH_(fin.Verified_At),
          pdfFile
        );
        updateRowFields_(financeSheet, entry.rowIndex, { Email2_Status: 'SENT' });
        sentCount++;
      } catch (err) {
        Logger.log('Retry Email 2 failed: ' + err.message);
        stillQueued++;
      }
    }

    // C) Retry Revision Emails (05_Revision_Log: Data_Status === 'QUEUED_QUOTA')
    const revRows = readSheetObjects_(revSheet);
    for (let i = 0; i < revRows.length; i++) {
      const entry = revRows[i];
      const rev = entry.data;
      if (String(rev.Data_Status || '').trim().toUpperCase() !== 'QUEUED_QUOTA') continue;
      if (!String(rev.Revised_PDF_URL || '').trim()) continue;

      if (!canSendEmailSafely_(settings)) {
        stillQueued++;
        continue;
      }

      const orderEntry = ordersById[String(rev.Order_ID || '').trim()];
      if (!orderEntry) continue;

      const order = orderEntry.data;
      const pdfFile = getDriveFileFromUrl_(rev.Revised_PDF_URL);
      try {
        sendRevisionEmail_(
          String(order.Email || '').trim(),
          String(order.Customer_Name || ''),
          String(order.Order_ID || ''),
          String(rev.Rev_ID || ''),
          Number(rev.New_Version || order.Version || 2),
          Number(rev.Price_Diff || 0),
          pdfFile
        );
        updateRowFields_(revSheet, entry.rowIndex, { Data_Status: 'EMAIL_SENT' });
        sentCount++;
      } catch (err) {
        Logger.log('Retry Revision email failed: ' + err.message);
        stillQueued++;
      }
    }

    SpreadsheetApp.flush();

    notifyUi_(
      ui,
      'ส่งอีเมลค้างคิวเสร็จสิ้น\n\n' +
        '- ส่งสำเร็จรอบนี้: ' + sentCount + ' ฉบับ\n' +
        '- ยังค้างคิว (รอโควตาวันถัดไป): ' + stillQueued + ' ฉบับ\n' +
        '- โควตาอีเมลคงเหลือวันนี้: ' + MailApp.getRemainingDailyQuota() + ' ฉบับ'
    );
  } catch (err) {
    notifyUi_(ui, 'เกิดข้อผิดพลาดในการส่งอีเมลค้างคิว: ' + err.message);
  } finally {
    lock.releaseLock();
  }
}

// ============================================================================
// 7. PLAIN TEXT EMAIL TEMPLATES & QUOTA GUARD
// ============================================================================

function canSendEmailSafely_(settings) {
  const cap = Number(settings.Daily_Email_Safety_Cap || DEFAULT_DAILY_EMAIL_SAFETY_CAP);
  const reserveBuffer = Math.max(FREE_GMAIL_DAILY_LIMIT - cap, 15);
  const remaining = MailApp.getRemainingDailyQuota();
  return remaining > reserveBuffer;
}

function sendOrderConfirmationEmail_(toEmail, customerName, orderId, grandTotal, transferDate, transferTime, pdfFile) {
  if (!toEmail) return;
  const subject = '[' + STUDIO_NAME + '] ยืนยันการรับคำสั่งซื้อ ' + orderId + ' — อยู่ระหว่างตรวจสอบยอดชำระเงิน';
  const body =
    'เรียนคุณ ' + customerName + '\n\n' +
    STUDIO_NAME + ' ได้รับคำสั่งซื้อและหลักฐานการชำระเงินของท่านเรียบร้อยแล้ว\n\n' +
    '• หมายเลขคำสั่งซื้อ: ' + orderId + '\n' +
    '• ยอดสุทธิที่แจ้งโอน: ' + formatMoney_(grandTotal) + ' บาท\n' +
    (transferDate ? '• วัน–เวลาโอนตามแจ้ง: ' + transferDate + (transferTime ? ' ' + transferTime : '') + '\n' : '') +
    '• สถานะปัจจุบัน: อยู่ระหว่างตรวจสอบยอดชำระเงิน\n\n' +
    (pdfFile ? 'เอกสารยืนยันคำสั่งซื้อแนบอยู่ในไฟล์ PDF ของอีเมลฉบับนี้\n' : '') +
    'เมื่อทีมงานตรวจสอบยอดชำระเงินเรียบร้อยแล้ว ระบบจะจัดส่งใบเสร็จรับเงินให้ท่านอีกครั้งทางอีเมลนี้\n\n' +
    'หากต้องการสอบถามเพิ่มเติมหรือแจ้งเปลี่ยนขนาดก่อนปิดรอบการผลิต สามารถติดต่อเราได้ที่ LINE OA @560rvliy พร้อมแจ้งหมายเลขคำสั่งซื้อ\n\n' +
    'ขอขอบคุณที่ร่วมเป็นส่วนหนึ่งของ ' + STUDIO_NAME + '\n' +
    STUDIO_EMAIL_DISPLAY;

  const options = { name: STUDIO_NAME };
  if (pdfFile) {
    options.attachments = [pdfFile.getAs(MimeType.PDF).setName(pdfFile.getName())];
  }
  MailApp.sendEmail(toEmail, subject, body, options);
}

function sendVerifiedReceiptEmail_(toEmail, customerName, orderId, txnId, verifiedAmount, verifiedAtStr, pdfFile) {
  if (!toEmail) return;
  const subject = '[' + STUDIO_NAME + '] ใบเสร็จรับเงินและยืนยันการตรวจสอบยอดชำระเงิน — ' + orderId;
  const body =
    'เรียนคุณ ' + customerName + '\n\n' +
    STUDIO_NAME + ' ได้ตรวจสอบและยืนยันยอดชำระเงินของท่านเรียบร้อยแล้ว\n\n' +
    '• หมายเลขคำสั่งซื้อ: ' + orderId + '\n' +
    '• รหัสอ้างอิงธุรกรรม: ' + txnId + '\n' +
    '• ยอดชำระเงินที่ตรวจสอบแล้ว: ' + formatMoney_(verifiedAmount) + ' บาท\n' +
    '• วันที่ตรวจสอบยอด: ' + verifiedAtStr + '\n' +
    '• สถานะปัจจุบัน: ตรวจสอบยอดชำระเงินเรียบร้อยแล้ว\n\n' +
    (pdfFile ? 'ท่านสามารถตรวจสอบใบเสร็จรับเงินฉบับสมบูรณ์ได้จากไฟล์ PDF ที่แนบมากับอีเมลฉบับนี้\n\n' : '') +
    'หากมีข้อสงสัยเพิ่มเติม สามารถติดต่อเราได้ที่ LINE OA @560rvliy พร้อมแจ้งหมายเลขคำสั่งซื้อ\n\n' +
    'ขอขอบคุณเป็นอย่างสูง\n' +
    STUDIO_NAME + ' (' + STUDIO_EMAIL_DISPLAY + ')';

  const options = { name: STUDIO_NAME };
  if (pdfFile) {
    options.attachments = [pdfFile.getAs(MimeType.PDF).setName(pdfFile.getName())];
  }
  MailApp.sendEmail(toEmail, subject, body, options);
}

function sendRevisionEmail_(toEmail, customerName, orderId, revId, newVersion, priceDiff, pdfFile) {
  if (!toEmail) return;
  const diffNote =
    priceDiff > 0
      ? 'มียอดชำระเพิ่มเติม +' + formatMoney_(priceDiff) + ' บาท (กรุณาติดต่อทีมงานทาง LINE OA @560rvliy เพื่อแนบหลักฐานการโอนส่วนต่าง)'
      : priceDiff < 0
      ? 'มียอดคืนเงิน ' + formatMoney_(Math.abs(priceDiff)) + ' บาท (ทีมงานจะดำเนินการคืนยอดให้ท่าน)'
      : 'ไม่มีส่วนต่างยอดชำระเพิ่มเติม';

  const subject = '[' + STUDIO_NAME + '] ใบยืนยันคำสั่งซื้อฉบับแก้ไข (ฉบับที่ ' + newVersion + ') — ' + orderId;
  const body =
    'เรียนคุณ ' + customerName + '\n\n' +
    STUDIO_NAME + ' ได้ดำเนินการแก้ไขรายละเอียดคำสั่งซื้อของท่านเรียบร้อยแล้ว\n\n' +
    '• หมายเลขคำสั่งซื้อ: ' + orderId + '\n' +
    '• รหัสอ้างอิงการแก้ไข: ' + revId + '\n' +
    '• ฉบับเอกสารล่าสุด: ฉบับที่ ' + newVersion + '\n' +
    '• ส่วนต่างยอดชำระ: ' + diffNote + '\n' +
    '• สถานะปัจจุบัน: แก้ไขรายการคำสั่งซื้อเรียบร้อยแล้ว\n\n' +
    (pdfFile ? 'รายละเอียดรายการสินค้าล่าสุดแนบอยู่ในไฟล์ PDF ของอีเมลฉบับนี้\n\n' : '') +
    'หากมีข้อสงสัยเพิ่มเติม สามารถติดต่อเราได้ที่ LINE OA @560rvliy พร้อมแจ้งหมายเลขคำสั่งซื้อ\n\n' +
    'ขอแสดงความนับถือ\n' +
    STUDIO_NAME + ' (' + STUDIO_EMAIL_DISPLAY + ')';

  const options = { name: STUDIO_NAME };
  if (pdfFile) {
    options.attachments = [pdfFile.getAs(MimeType.PDF).setName(pdfFile.getName())];
  }
  MailApp.sendEmail(toEmail, subject, body, options);
}

// ============================================================================
// 8. DRIVE & GOOGLE DOCS PDF HELPERS
// ============================================================================

function saveSlipToDrive_(base64Data, mimeType, fileName) {
  const folderId = PropertiesService.getScriptProperties().getProperty('SLIPS_FOLDER_ID');
  if (!folderId) return 'PENDING_EVIDENCE';

  const cleanBase64 = String(base64Data).replace(/^data:[^;]+;base64,/, '');
  const bytes = Utilities.base64Decode(cleanBase64);
  const blob = Utilities.newBlob(bytes, mimeType || 'image/jpeg', fileName);
  const folder = DriveApp.getFolderById(folderId);
  const file = folder.createFile(blob);
  return file.getUrl();
}

// Standard English PDF Filename Builders (Option 1 — Approved V2.3.1, ZERO TEMP_ / TXN / _v1 leak)
function buildOrderConfirmationFilename_(orderId) {
  return String(orderId || '').trim() + '_Order_Confirmation.pdf';
}

function buildPaymentReceiptFilename_(orderId, receiptSequence) {
  const id = String(orderId || '').trim();
  const seq = Math.floor(Number(receiptSequence || 1));
  if (seq > 1) {
    return id + '_Payment_Receipt_' + seq + '.pdf';
  }
  return id + '_Payment_Receipt.pdf';
}

function buildRevisedOrderFilename_(orderId, newVersion) {
  const id = String(orderId || '').trim();
  const ver = Math.max(2, Math.floor(Number(newVersion || 2)));
  return id + '_Revised_Order_v' + ver + '.pdf';
}

/**
 * Pure Read-Only Customer Order Status Display Mapper (V2.3.1)
 * Derives clean Thai customer-facing status from real sheet states WITHOUT mutating any sheet.
 * @param {string} realOrderStatus - Real 02_Orders.Acceptance_Status (or order status)
 * @param {string} realFinanceStatus - Real 04_Finance_Verification.Finance_Status
 * @returns {string} Customer-facing Thai status text
 */
function formatCustomerOrderStatus(realOrderStatus, realFinanceStatus) {
  const orderSt = String(realOrderStatus || '').trim().toUpperCase();
  const finSt = String(realFinanceStatus || '').trim().toUpperCase();

  if (orderSt === 'ACCEPTED' || orderSt === 'CONFIRMED') {
    return 'ยืนยันคำสั่งซื้อเรียบร้อยแล้ว';
  }
  if (orderSt === 'IN_PRODUCTION') {
    return 'อยู่ระหว่างการผลิต';
  }
  if (orderSt === 'SHIPPED' || orderSt === 'DELIVERED') {
    return 'จัดส่งสินค้าเรียบร้อยแล้ว';
  }
  if (orderSt === 'COMPLETED') {
    return 'ดำเนินการเสร็จสมบูรณ์';
  }
  if (orderSt === 'CANCELLED') {
    return 'ยกเลิกคำสั่งซื้อ';
  }
  if (finSt === 'VERIFIED') {
    return 'ยืนยันการชำระเงินแล้ว — รอดำเนินการตามรอบการผลิต';
  }
  return 'อยู่ระหว่างตรวจสอบยอดชำระเงิน';
}

function formatDiscountDisplay_(discountAmount) {
  const disc = Number(discountAmount || 0);
  return disc > 0 ? '-' + formatMoney_(disc) + ' บาท' : '';
}

function formatDiscountLine_(discountAmount) {
  const disc = Number(discountAmount || 0);
  return disc > 0 ? FAMILY_SET_DISCOUNT_LABEL + ': -' + formatMoney_(disc) + ' บาท' : '';
}

function formatPriceDiffDisplay_(priceDiff) {
  const diff = Number(priceDiff || 0);
  if (diff > 0) return '+' + formatMoney_(diff);
  if (diff < 0) return '-' + formatMoney_(Math.abs(diff));
  return '0';
}

function formatCustomerItemDisplay_(item, catalogData) {
  const it = item || {};
  const cat = catalogData || {};
  const rawName = String(it.productName || cat.Product_Name || '').trim();
  const skuId = String(it.skuId || it.SKU_ID || cat.SKU_ID || '').trim();
  const ipRef = String(it.ipDesignRef || it.IP_Design_Ref || cat.IP_Design_Ref || '').trim();
  const rawSize = String(it.sizeLabel || it.Size_Label || cat.Size_Label || '').trim();

  let colorLabel = String(it.colorLabel || cat.Color || '').trim();
  if (!colorLabel) {
    const colorProbe = (rawName + ' ' + ipRef + ' ' + skuId).toUpperCase();
    if (
      rawName.indexOf('สีขาว') !== -1 ||
      rawName.indexOf('(ขาว)') !== -1 ||
      colorProbe.indexOf('WHT') !== -1 ||
      colorProbe.indexOf('WHITE') !== -1
    ) {
      colorLabel = 'สีขาว';
    } else if (
      rawName.indexOf('สีดำ') !== -1 ||
      rawName.indexOf('(ดำ)') !== -1 ||
      colorProbe.indexOf('BLK') !== -1 ||
      colorProbe.indexOf('BLACK') !== -1
    ) {
      colorLabel = 'สีดำ';
    }
  }

  let cleanName = rawName
    .replace(/\s*\[[^\]]*\]\s*/g, ' ')
    .replace(/\s*\((?:สีดำ|สีขาว|ดำ|ขาว|Black|White)\)\s*$/i, '')
    .replace(/\s*[—–-]\s*(?:สีดำ|สีขาว|Black|White)\s*$/i, '')
    .replace(/\s+/g, ' ')
    .trim();

  if (!cleanName) {
    const grp = deriveDesignGroup_({ ipDesignRef: ipRef, skuId: skuId });
    if (grp === 'SH01') cleanName = 'พี่ทศ | FLOAT';
    else if (grp === 'SH02') cleanName = 'พี่สหัส | OVERFLOW';
    else cleanName = 'สินค้า KMA STUDIO';
  }

  let out = cleanName;
  if (colorLabel) {
    out += ' — ' + colorLabel;
  }
  if (rawSize) {
    out += ' (' + rawSize + ')';
  }
  return out;
}

function buildTemplate01Placeholders_(params) {
  const p = params || {};
  const pricing = p.pricing || {};
  const itemsTableText = formatItemsTableRows_(
    p.items || [],
    pricing.discountAmount || 0,
    pricing.promoDisplayLabel || pricing.promoLabel || '',
    p.catalogBySku
  );
  return {
    '{{ORDER_ID}}': String(p.orderId || ''),
    '{{ORDER_DATE}}': String(p.orderDateStr || ''),
    '{{BATCH_CODE}}': String(p.batchCode || ''),
    '{{VERSION}}': String(p.version || '1'),
    '{{CUSTOMER_NAME}}': String(p.customerName || ''),
    '{{PHONE}}': String(p.phone || ''),
    '{{EMAIL}}': String(p.email || ''),
    '{{LINE_ID}}': String(p.lineId || '-'),
    '{{FULFILLMENT_TYPE}}': String(p.fulfillmentLabel || ''),
    '{{CAMP_GROUP_NOTE}}': String(p.campGroupNote || '-'),
    '{{SHIPPING_ADDRESS}}': String(p.shippingAddress || '-'),
    '{{ITEMS_TABLE_ROWS}}': itemsTableText,
    '{{GROSS_SUBTOTAL}}': formatMoney_(pricing.grossSubtotal || 0),
    '{{DISCOUNT_DISPLAY}}': formatDiscountDisplay_(pricing.discountAmount || 0),
    '{{DISCOUNT_LINE}}': formatDiscountLine_(pricing.discountAmount || 0),
    '{{SUBTOTAL}}': formatMoney_(pricing.netSubtotal || 0),
    '{{SHIPPING_FEE}}': formatMoney_(pricing.shippingFee || 0),
    '{{GRAND_TOTAL}}': formatMoney_(pricing.grandTotal || 0),
    '{{TXN_ID}}': String(p.txnId || ''),
    '{{REPORTED_AMOUNT}}': formatMoney_(pricing.grandTotal || 0),
    '{{TRANSFER_DATE}}': String(p.transferDateStr || ''),
    '{{TRANSFER_TIME}}': String(p.transferTimeStr || ''),
    '{{ACCEPTANCE_STATUS}}': formatCustomerOrderStatus('PENDING_VERIFICATION', 'UNVERIFIED'),
    '{{PRODUCT_TERMS}}': String(p.combinedTerms || '-')
  };
}

function buildTemplate02Placeholders_(params) {
  const p = params || {};
  const order = p.order || {};
  const fin = p.financeRow || {};
  const items = p.items || [];
  const settings = p.settings || {};

  const orderNetSubtotal = Number(order.Subtotal || 0);
  const computedGrossSum =
    p.grossItemsSum != null
      ? Number(p.grossItemsSum)
      : items.reduce(function (acc, it) {
          return acc + Number(it.lineTotal || 0);
        }, 0);
  const recordedDiscount =
    order.Discount_Amount != null && order.Discount_Amount !== ''
      ? Number(order.Discount_Amount)
      : Math.max(0, computedGrossSum - orderNetSubtotal);
  const grossSubtotal =
    computedGrossSum > 0 ? computedGrossSum : orderNetSubtotal + recordedDiscount;
  const shippingFee = Number(order.Shipping_Fee_Charged || 0);
  const grandTotal =
    order.Grand_Total != null && order.Grand_Total !== ''
      ? Number(order.Grand_Total)
      : Math.max(0, grossSubtotal - recordedDiscount) + shippingFee;
  const recordedPromoLabel = extractPromoLabelFromDetail_(
    order.Promo_Detail,
    settings.Promo_Label
  );
  const itemsTableText = formatItemsTableRows_(
    items,
    recordedDiscount,
    recordedPromoLabel,
    p.catalogBySku
  );
  const customerOrderStatus = formatCustomerOrderStatus(
    order.Acceptance_Status,
    fin.Finance_Status
  );

  return {
    '{{TXN_ID}}': String(p.txnId || ''),
    '{{ORDER_ID}}': String(p.orderId || ''),
    '{{VERIFIED_AT}}': String(p.verifiedAtStr || ''),
    '{{VERSION}}': String(p.versionStr || '1'),
    '{{CUSTOMER_NAME}}': String(order.Customer_Name || ''),
    '{{PHONE}}': String(order.Phone || ''),
    '{{EMAIL}}': String(order.Email || ''),
    '{{FULFILLMENT_TYPE}}': String(order.Fulfillment_Type || ''),
    '{{SHIPPING_ADDRESS}}': String(order.Shipping_Address || '-'),
    '{{CAMP_GROUP_NOTE}}': String(order.Camp_Group_Note || '-'),
    '{{ITEMS_TABLE_ROWS}}': itemsTableText,
    '{{GROSS_SUBTOTAL}}': formatMoney_(grossSubtotal),
    '{{DISCOUNT_DISPLAY}}': formatDiscountDisplay_(recordedDiscount),
    '{{DISCOUNT_LINE}}': formatDiscountLine_(recordedDiscount),
    '{{SUBTOTAL}}': formatMoney_(orderNetSubtotal),
    '{{SHIPPING_FEE}}': formatMoney_(shippingFee),
    '{{GRAND_TOTAL}}': formatMoney_(grandTotal),
    '{{VERIFIED_AMOUNT}}': formatMoney_(p.verifiedAmount || 0),
    '{{TRANSFER_DATE}}': String(p.transferDateStr || ''),
    '{{TRANSFER_TIME}}': String(p.transferTimeStr || ''),
    '{{VERIFIED_BY}}': String(p.verifiedBy || ''),
    '{{ACCEPTANCE_STATUS}}': customerOrderStatus,
    '{{PRODUCT_TERMS}}': String(p.combinedTerms || '-')
  };
}

function buildTemplate03Placeholders_(params) {
  const p = params || {};
  const order = p.order || {};
  const revPricing = p.revPricing || {};
  const itemsTableText = formatItemsTableRows_(
    p.items || [],
    revPricing.discountAmount || 0,
    revPricing.promoDisplayLabel || revPricing.promoLabel || '',
    p.catalogBySku
  );
  const oldDisplay = String(p.oldItemDisplay || '-');
  const newDisplay = String(p.newItemDisplay || '-');

  return {
    '{{NEW_VERSION}}': String(p.newVersion || 2),
    '{{REV_ID}}': String(p.revId || ''),
    '{{ORDER_ID}}': String(p.orderId || ''),
    '{{REVISED_AT}}': String(p.revisedAtStr || ''),
    '{{EDITED_BY}}': String(p.editedBy || ''),
    '{{CUSTOMER_NAME}}': String(order.Customer_Name || ''),
    '{{PHONE}}': String(order.Phone || ''),
    '{{EMAIL}}': String(order.Email || ''),
    '{{FULFILLMENT_TYPE}}': String(order.Fulfillment_Type || ''),
    '{{OLD_ITEM_DISPLAY}}': oldDisplay,
    '{{NEW_ITEM_DISPLAY}}': newDisplay,
    '{{OLD_SKU}}': oldDisplay,
    '{{NEW_SKU}}': newDisplay,
    '{{OLD_QTY}}': String(p.oldQty != null ? p.oldQty : ''),
    '{{NEW_QTY}}': String(p.newQty != null ? p.newQty : ''),
    '{{REVISION_REASON}}': String(p.reason || '-'),
    '{{PRICE_DIFF}}': formatPriceDiffDisplay_(p.priceDiff || 0),
    '{{FINANCE_TXN_REF}}': String(p.financeTxnRef || '-'),
    '{{ITEMS_TABLE_ROWS}}': itemsTableText,
    '{{GROSS_SUBTOTAL}}': formatMoney_(revPricing.grossSubtotal || 0),
    '{{DISCOUNT_DISPLAY}}': formatDiscountDisplay_(revPricing.discountAmount || 0),
    '{{DISCOUNT_LINE}}': formatDiscountLine_(revPricing.discountAmount || 0),
    '{{SUBTOTAL}}': formatMoney_(revPricing.netSubtotal || 0),
    '{{SHIPPING_FEE}}': formatMoney_(revPricing.shippingFee || 0),
    '{{GRAND_TOTAL}}': formatMoney_(revPricing.grandTotal || 0),
    '{{PRODUCT_TERMS}}': String(p.combinedTerms || '-')
  };
}

function removeZeroDiscountLinesFromDoc_(container) {
  if (!container) return;
  const markers = ['{{DISCOUNT_DISPLAY}}', '{{DISCOUNT_LINE}}'];

  // 1) Remove table rows containing discount placeholder when discount === 0
  if (typeof container.getTables === 'function') {
    const tables = container.getTables();
    for (let t = 0; t < tables.length; t++) {
      const table = tables[t];
      for (let r = table.getNumRows() - 1; r >= 0; r--) {
        const row = table.getRow(r);
        const rowText = String(row.getText() || '');
        const hasMarker = markers.some(function (m) {
          return rowText.indexOf(m) !== -1;
        });
        if (hasMarker) {
          if (table.getNumRows() > 1) {
            table.removeRow(r);
          } else {
            row.clear();
          }
        }
      }
    }
  }

  // 2) Remove standalone paragraphs containing discount placeholder when discount === 0
  if (typeof container.getParagraphs === 'function') {
    const paragraphs = container.getParagraphs();
    for (let p = paragraphs.length - 1; p >= 0; p--) {
      const para = paragraphs[p];
      const text = String(para.getText() || '');
      const hasMarker = markers.some(function (m) {
        return text.indexOf(m) !== -1;
      });
      if (hasMarker) {
        try {
          const parent = para.getParent();
          if (parent && parent.getNumChildren() > 1) {
            para.removeFromParent();
          } else {
            para.setText('');
          }
        } catch (err) {
          para.setText('');
        }
      }
    }
  }
}

function generatePdfFromTemplate_(templateId, pdfFileName, placeholderMap) {
  const pdfFolderId = PropertiesService.getScriptProperties().getProperty('PDFS_FOLDER_ID');
  if (!pdfFolderId) {
    throw new Error('ยังไม่ได้ตั้งค่า Script Property: PDFS_FOLDER_ID');
  }

  const cleanPdfName = String(pdfFileName || 'KMA_STUDIO_Document.pdf')
    .trim()
    .replace(/^TEMP_/i, '');
  const finalPdfName = /\.pdf$/i.test(cleanPdfName) ? cleanPdfName : cleanPdfName + '.pdf';
  const cleanDocTitle = finalPdfName.replace(/\.pdf$/i, '');

  const pdfFolder = DriveApp.getFolderById(pdfFolderId);
  const templateFile = DriveApp.getFileById(templateId);
  // Name the temporary working Doc with the clean final document title (NO TEMP_ prefix)
  // so exported PDF title metadata and filename NEVER leak TEMP_.
  const workingDocCopy = templateFile.makeCopy(cleanDocTitle, pdfFolder);

  try {
    const doc = DocumentApp.openById(workingDocCopy.getId());
    const targets = [doc.getBody()];
    if (doc.getHeader()) targets.push(doc.getHeader());
    if (doc.getFooter()) targets.push(doc.getFooter());

    const hideZeroDiscount =
      placeholderMap &&
      Object.prototype.hasOwnProperty.call(placeholderMap, '{{DISCOUNT_DISPLAY}}') &&
      String(placeholderMap['{{DISCOUNT_DISPLAY}}'] || '').trim() === '';

    const keys = Object.keys(placeholderMap);
    for (let t = 0; t < targets.length; t++) {
      const container = targets[t];
      if (hideZeroDiscount) {
        removeZeroDiscountLinesFromDoc_(container);
      }
      for (let k = 0; k < keys.length; k++) {
        const key = keys[k];
        const escapedPattern = escapeRegex_(key);
        const safeValue = String(placeholderMap[key] == null ? '' : placeholderMap[key]).replace(/\$/g, '$$$$');
        container.replaceText(escapedPattern, safeValue);
      }
    }

    doc.saveAndClose();

    const pdfBlob = workingDocCopy.getAs(MimeType.PDF).setName(finalPdfName);
    const pdfFile = pdfFolder.createFile(pdfBlob);
    return pdfFile;
  } finally {
    workingDocCopy.setTrashed(true);
  }
}

function getDriveFileFromUrl_(url) {
  const str = String(url || '').trim();
  if (!str) return null;
  const match = str.match(/[-\w]{25,}/);
  if (!match) return null;
  try {
    return DriveApp.getFileById(match[0]);
  } catch (err) {
    Logger.log('Unable to load Drive file from URL: ' + err.message);
    return null;
  }
}

// ============================================================================
// 9. DATE / TIME / TEXT FORMATTING HELPERS (Asia/Bangkok)
// ============================================================================

function formatDateTH_(value) {
  if (!value) return '-';
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, TIMEZONE, 'dd/MM/yyyy');
  }
  const str = String(value).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) {
    const p = str.split('-');
    return p[2] + '/' + p[1] + '/' + p[0];
  }
  if (/^\d{2}\/\d{2}\/\d{4}$/.test(str)) {
    return str;
  }
  const parsed = new Date(str);
  if (!isNaN(parsed.getTime())) {
    return Utilities.formatDate(parsed, TIMEZONE, 'dd/MM/yyyy');
  }
  return str;
}

function formatTimeTH_(value) {
  if (!value) return '-';
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return Utilities.formatDate(value, TIMEZONE, 'HH:mm') + ' น.';
  }
  const str = String(value).trim();
  if (/^\d{1,2}:\d{2}\s*น\.?$/.test(str)) {
    return str.replace(/น\.?$/, 'น.');
  }
  const hmMatch = str.match(/^(\d{1,2}):(\d{2})/);
  if (hmMatch) {
    return padNumber_(Number(hmMatch[1]), 2) + ':' + hmMatch[2] + ' น.';
  }
  return str;
}

function formatDateTimeTH_(value) {
  if (!value) return '-';
  if (Object.prototype.toString.call(value) === '[object Date]' && !isNaN(value.getTime())) {
    return (
      Utilities.formatDate(value, TIMEZONE, 'dd/MM/yyyy') +
      ' ' +
      Utilities.formatDate(value, TIMEZONE, 'HH:mm') +
      ' น.'
    );
  }
  return String(value).trim();
}

function formatMoney_(num) {
  const n = Number(num || 0);
  return n.toLocaleString('en-US', { minimumFractionDigits: 0, maximumFractionDigits: 2 });
}

function extractPromoLabelFromDetail_(promoDetail, fallbackLabel) {
  const raw = String(promoDetail || '').trim();
  if (raw) {
    const idx = raw.indexOf(' [');
    if (idx > 0) return raw.substring(0, idx).trim();
    return raw;
  }
  return String(fallbackLabel || '').trim() || DEFAULT_PROMO_LABEL;
}

function formatItemsTableRows_(items, discountAmount, promoLabel, catalogBySku) {
  if (!items || items.length === 0) return '-';
  const lines = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    const catEntry = catalogBySku && it.skuId ? catalogBySku[it.skuId] : null;
    const catData = catEntry ? catEntry.data || catEntry : null;
    const itemDisplay = formatCustomerItemDisplay_(it, catData);
    lines.push(
      (i + 1) +
        '. ' +
        itemDisplay +
        ' • จำนวน ' +
        it.qty +
        ' ตัว — ' +
        formatMoney_(it.lineTotal) +
        ' บาท'
    );
  }

  const disc = Number(discountAmount || 0);
  if (disc > 0) {
    lines.push(FAMILY_SET_DISCOUNT_LABEL + ' — -' + formatMoney_(disc) + ' บาท');
  }

  return lines.join('\n');
}

function collectTermsForItems_(items, catalogBySku, settings) {
  const list = [];
  const seen = {};
  if (settings && settings.Default_Terms) {
    const dt = String(settings.Default_Terms).trim();
    if (dt) {
      list.push(dt);
      seen[dt] = true;
    }
  }
  for (let i = 0; i < items.length; i++) {
    const cat = catalogBySku[items[i].skuId];
    const t = cat ? String(cat.data.Product_Terms || '').trim() : '';
    if (t && !seen[t]) {
      list.push(t);
      seen[t] = true;
    }
  }
  return list.join('\n\n') || '-';
}

// ============================================================================
// 10. SHEET & ID UTILITIES (ZERO-BREAK TRAILING AUDIT COLUMNS)
// ============================================================================

function readSettingsMap_(ss) {
  const sheet = ss.getSheetByName(SHEETS.SETTINGS);
  const rows = readSheetObjects_(sheet);
  const map = {};
  for (let i = 0; i < rows.length; i++) {
    const key = String(rows[i].data.Setting_Key || '').trim();
    if (key) {
      map[key] = rows[i].data.Setting_Value;
    }
  }
  return map;
}

function getHeaderMap_(sheet) {
  if (!sheet) throw new Error('ไม่พบชีตที่ระบุใน Google Sheet');
  const lastCol = sheet.getLastColumn();
  if (lastCol === 0) return {};
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const map = {};
  for (let c = 0; c < headers.length; c++) {
    const name = String(headers[c] || '').trim();
    if (name) map[name] = c + 1;
  }
  return map;
}

/**
 * Appends audit column headers ONLY after the last existing column if absent.
 * Never shifts or reorders existing columns A–W in 02_Orders.
 */
function ensureTrailingHeaders_(sheet, headerNames) {
  if (!sheet || !Array.isArray(headerNames) || headerNames.length === 0) return;
  let headerMap = getHeaderMap_(sheet);
  let lastCol = sheet.getLastColumn();

  for (let i = 0; i < headerNames.length; i++) {
    const colName = String(headerNames[i] || '').trim();
    if (!colName || headerMap[colName]) continue;
    lastCol += 1;
    sheet.getRange(1, lastCol).setValue(colName);
    headerMap[colName] = lastCol;
  }
}

function readSheetObjects_(sheet) {
  if (!sheet) return [];
  const lastRow = sheet.getLastRow();
  const lastCol = sheet.getLastColumn();
  if (lastRow < 2 || lastCol === 0) return [];

  const values = sheet.getRange(1, 1, lastRow, lastCol).getValues();
  const headers = values[0].map(function (h) {
    return String(h || '').trim();
  });

  const result = [];
  for (let r = 1; r < values.length; r++) {
    const rowArr = values[r];
    let hasAnyValue = false;
    const obj = {};
    for (let c = 0; c < headers.length; c++) {
      if (!headers[c]) continue;
      const val = rowArr[c];
      if (val !== '' && val !== null && val !== undefined) hasAnyValue = true;
      obj[headers[c]] = val;
    }
    if (hasAnyValue) {
      result.push({ rowIndex: r + 1, data: obj });
    }
  }
  return result;
}

function appendRowByHeaders_(sheet, fieldMap) {
  const lastCol = sheet.getLastColumn();
  const headers = sheet.getRange(1, 1, 1, lastCol).getValues()[0];
  const rowArray = [];
  for (let c = 0; c < headers.length; c++) {
    const key = String(headers[c] || '').trim();
    rowArray.push(Object.prototype.hasOwnProperty.call(fieldMap, key) ? fieldMap[key] : '');
  }
  sheet.appendRow(rowArray);
  return sheet.getLastRow();
}

function updateRowFields_(sheet, rowIndex, fieldMap) {
  const headerMap = getHeaderMap_(sheet);
  const keys = Object.keys(fieldMap);
  for (let i = 0; i < keys.length; i++) {
    const col = headerMap[keys[i]];
    if (col) {
      sheet.getRange(rowIndex, col).setValue(fieldMap[keys[i]]);
    }
  }
}

function indexRowsByKey_(rows, keyName) {
  const map = {};
  for (let i = 0; i < rows.length; i++) {
    const k = String(rows[i].data[keyName] || '').trim();
    if (k) map[k] = rows[i];
  }
  return map;
}

function generateOrderId_(orderSheet, now) {
  const prefix = 'KMA-ST-' + Utilities.formatDate(now, TIMEZONE, 'yyyyMM') + '-';
  return generateNextSequenceId_(orderSheet, 'Order_ID', prefix, 4);
}

function generateTxnId_(financeSheet, now) {
  const prefix = 'TXN-' + Utilities.formatDate(now, TIMEZONE, 'yyyyMM') + '-';
  return generateNextSequenceId_(financeSheet, 'Txn_ID', prefix, 4);
}

function generateRevId_(revSheet, now) {
  const prefix = 'REV-' + Utilities.formatDate(now, TIMEZONE, 'yyyyMM') + '-';
  return generateNextSequenceId_(revSheet, 'Rev_ID', prefix, 4);
}

function generateNextSequenceId_(sheet, headerName, prefix, padLength) {
  const rows = readSheetObjects_(sheet);
  let maxSeq = 0;
  for (let i = 0; i < rows.length; i++) {
    const id = String(rows[i].data[headerName] || '').trim();
    if (id.indexOf(prefix) === 0) {
      const seq = Number(id.substring(prefix.length));
      if (!isNaN(seq) && seq > maxSeq) maxSeq = seq;
    }
  }
  return prefix + padNumber_(maxSeq + 1, padLength);
}

function padNumber_(num, length) {
  let s = String(num);
  while (s.length < length) s = '0' + s;
  return s;
}

function isTruthy_(val) {
  if (val === true || val === 1) return true;
  const s = String(val || '').trim().toUpperCase();
  return s === 'TRUE' || s === 'YES' || s === '1';
}

function escapeRegex_(str) {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function jsonResponse_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(
    ContentService.MimeType.JSON
  );
}
