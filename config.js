/**
 * KMA STUDIO — Storefront Configuration, Brand Metadata & Fallback Mock Data (V1.1)
 * Zero-Build Static Architecture (Loaded via standard <script> tag for file:// and GitHub Pages compatibility)
 */
(function () {
  'use strict';

  function buildV10Images(prefix) {
    return [1, 2, 3, 4, 5].map(function (n) {
      return 'images/' + prefix + '-0' + n + '.jpg';
    });
  }

  function buildMockDesignSkus(designRefPrefix, skuPrefix, productName, colorCode, colorLabel, imgPrefix, pricesByTier, terms) {
    var imgStr = buildV10Images(imgPrefix).join(', ');
    var sizes = [
      { code: 'K12', label: 'เด็ก 12', price: pricesByTier.kid },
      { code: 'K13', label: 'เด็ก 13', price: pricesByTier.kid },
      { code: 'K14', label: 'เด็ก 14', price: pricesByTier.kid },
      { code: 'K15', label: 'เด็ก 15', price: pricesByTier.kid },
      { code: 'AS', label: 'ผู้ใหญ่ S', price: pricesByTier.adult },
      { code: 'AM', label: 'ผู้ใหญ่ M', price: pricesByTier.adult },
      { code: 'AL', label: 'ผู้ใหญ่ L', price: pricesByTier.adult },
      { code: 'AXL', label: 'ผู้ใหญ่ XL', price: pricesByTier.adult },
      { code: 'A2XL', label: 'ผู้ใหญ่ 2XL', price: pricesByTier.plus2xl },
      { code: 'A3XL', label: 'ผู้ใหญ่ 3XL', price: pricesByTier.plus3xl }
    ];

    return sizes.map(function (s) {
      return {
        SKU_ID: skuPrefix + '-' + colorCode + '-' + s.code,
        IP_Design_Ref: designRefPrefix + '-' + colorCode,
        Product_Name: productName + ' (' + colorLabel + ')',
        Size_Label: s.label,
        Sale_Mode: 'PRE_ORDER',
        Unit_Price: s.price,
        Stock_Qty: 0,
        Product_Terms: terms,
        Image_URL: imgStr,
        Is_Active: true,
        Version: 1
      };
    });
  }

  function buildSh06Images() {
    return [1, 2, 3, 4, 5].map(function (n) {
      return 'images/sh06-0' + n + '.jpg';
    });
  }

  function buildMockSh06Skus(terms) {
    var imgStr = buildSh06Images().join(', ');
    var skus = [
      { code: 'KS', label: 'เด็ก S (อก 25" × ยาว 16" / สูง 90–110 ซม.)', price: 350 },
      { code: 'KM', label: 'เด็ก M (อก 27" × ยาว 18" / สูง 110–120 ซม.)', price: 350 },
      { code: 'KL', label: 'เด็ก L (อก 29" × ยาว 20" / สูง 120–130 ซม.)', price: 350 },
      { code: 'S', label: 'ผู้ใหญ่ S (อก 33" / ยาว 25")', price: 450 },
      { code: 'M', label: 'ผู้ใหญ่ M (อก 36" / ยาว 26")', price: 450 },
      { code: 'L', label: 'ผู้ใหญ่ L (อก 40" / ยาว 29")', price: 450 },
      { code: 'XL', label: 'ผู้ใหญ่ XL (อก 44" / ยาว 29.5")', price: 450 },
      { code: '2XL', label: 'ผู้ใหญ่ 2XL (อก 48" / ยาว 30")', price: 480 },
      { code: '3XL', label: 'ผู้ใหญ่ 3XL (อก 52" / ยาว 31")', price: 510 }
    ];

    return skus.map(function (s) {
      return {
        SKU_ID: 'KMA-SH06-CRM-' + s.code,
        IP_Design_Ref: 'KMA-ART-SHIRT06-REV4',
        Product_Name: 'พี่หนุ | RAYONG RIDE (สีครีม กุ๊นคอ–แขนสีสมอ)',
        Size_Label: s.label,
        Sale_Mode: 'PRE_ORDER',
        Unit_Price: s.price,
        Stock_Qty: 0,
        Product_Terms: terms,
        Image_URL: imgStr,
        Is_Active: true,
        Version: 1
      };
    });
  }

  var COMMON_PREORDER_TERMS =
    'สินค้ารายการนี้เปิดรับสั่งจองล่วงหน้า (Pre-order) กรุณาตรวจสอบสีและขนาดจากตารางขนาดก่อนยืนยันคำสั่งซื้อ';

  var TIER_1_PRICES = { kid: 290, adult: 390, plus2xl: 410, plus3xl: 430 };

  var MOCK_PRODUCTS = []
    .concat(buildMockSh06Skus(COMMON_PREORDER_TERMS))
    .concat(
      buildMockDesignSkus(
        'IP-SH02',
        'KMA-SH02',
        'พี่สหัส | OVERFLOW',
        'BLK',
        'สีดำ',
        'sh02-blk',
        TIER_1_PRICES,
        COMMON_PREORDER_TERMS
      )
    )
    .concat(
      buildMockDesignSkus(
        'IP-SH02',
        'KMA-SH02',
        'พี่สหัส | OVERFLOW',
        'WHT',
        'สีขาว',
        'sh02-wht',
        TIER_1_PRICES,
        COMMON_PREORDER_TERMS
      )
    )
    .concat(
      buildMockDesignSkus(
        'IP-SH01',
        'KMA-SH01',
        'พี่ทศ | FLOAT',
        'BLK',
        'สีดำ',
        'sh01-blk',
        TIER_1_PRICES,
        COMMON_PREORDER_TERMS
      )
    )
    .concat(
      buildMockDesignSkus(
        'IP-SH01',
        'KMA-SH01',
        'พี่ทศ | FLOAT',
        'WHT',
        'สีขาว',
        'sh01-wht',
        TIER_1_PRICES,
        COMMON_PREORDER_TERMS
      )
    );

  window.KMA_CONFIG = {
    // URL ของ Google Apps Script Web App หลัง Deploy (ลงท้ายด้วย /exec)
    API_URL: 'https://script.google.com/macros/s/AKfycbw-l1Pe526j3Rys85dwTLkZnOI6_G4vZNjh-ziKPuHO78XgZgtdoxBSdFdAJ07a9ClV/exec',

    // เชื่อมต่อ Google Sheet จริงผ่าน API_URL (false)
    MOCK_MODE: false,

    // ข้อมูลแบรนด์และช่องทางติดต่อทางการของ KMA STUDIO
    BRAND_NAME: 'KMA STUDIO',
    BRAND_TAGLINE: 'Crafting Culture, Redefining Artistry',
    STUDIO_EMAIL: 'kmastudio.th@gmail.com',
    STUDIO_FACEBOOK_LABEL: 'KMAStudio.TH',
    STUDIO_FACEBOOK_URL: 'https://www.facebook.com/KMAStudio.TH/',
    STUDIO_LINE_OA: '@560rvliy',
    STUDIO_LINE_URL: 'https://line.me/R/ti/p/@560rvliy',

    // ไฟล์ภาพระบบหลัก
    BRAND_LOGO: 'images/brand-logo.png',
    SIZE_CHART_IMAGE: 'images/chart-shirt.jpg',
    FALLBACK_PAYMENT_CARD_IMAGE: 'images/sys-qr-pay.png',

    // ตารางขนาดแยกเฉพาะรุ่น พี่หนุ | RAYONG RIDE (SH06 — ไซซ์เด็ก S/M/L แยกจากเบอร์ 12–15 ของ SH01/SH02)
    SH06_SIZE_CHART: {
      kidsNote: 'ใช้เฉพาะรุ่น พี่หนุ | RAYONG RIDE (เสื้อครีมกุ๊นคอ–แขนสีสมอ) — คนละระบบไซซ์กับเบอร์ 12–15 ของรุ่นพี่สหัสและพี่ทศ',
      toleranceNote: 'ขนาดเสื้ออาจคลาดเคลื่อนจากการตัดเย็บ ±1"',
      kids: [
        { size: 'เด็ก S', chest: '25"', length: '16"', height: '90–110 ซม.' },
        { size: 'เด็ก M', chest: '27"', length: '18"', height: '110–120 ซม.' },
        { size: 'เด็ก L', chest: '29"', length: '20"', height: '120–130 ซม.' }
      ],
      adults: [
        { size: 'ผู้ใหญ่ S', chest: '33"', length: '25"' },
        { size: 'ผู้ใหญ่ M', chest: '36"', length: '26"' },
        { size: 'ผู้ใหญ่ L', chest: '40"', length: '29"' },
        { size: 'ผู้ใหญ่ XL', chest: '44"', length: '29.5"' },
        { size: 'ผู้ใหญ่ 2XL', chest: '48"', length: '30"' },
        { size: 'ผู้ใหญ่ 3XL', chest: '52"', length: '31"' }
      ]
    },

    // ข้อมูลคอลเลกชันและ Artist’s Note (BATCH-2026-02: พี่หนุ -> พี่สหัส -> พี่ทศ)
    DESIGNS: {
      'IP-SH06': {
        designKey: 'IP-SH06',
        designRef: 'KMA-ART-SHIRT06-REV4',
        order: 1,
        displayName: 'พี่หนุ | RAYONG RIDE',
        subtitle: 'คอลเลกชันรถบัส 2RYG023 (Kid’s Multi Arts CAMP)',
        shortDescription:
          'เรื่องเล่าจากรถบัสระยอง 2RYG023 ปีแห่งจุดเริ่มต้นของ Kid’s Multi Arts CAMP เสื้อสีครีมกุ๊นคอ–แขนสีสมอ ใส่คู่ครอบครัวได้ทั้งเด็กและผู้ใหญ่',
        artistNoteParagraphs: [
          'ป้ายทะเบียนรถบัส 2RYG023 ที่พี่หนุพาออกเดินทาง ไม่ใช่แค่ตัวเลขสุ่ม แต่ซ่อนความหมายแทน "ระยอง (RYG)" และปี "2023" ซึ่งเป็นปีแรกที่เราเริ่มต้นสร้าง Kid’s Multi Arts CAMP ขึ้นมาด้วยความตั้งใจ ลายนี้จึงเป็นเหมือนบันทึกความทรงจำแสนสนุกที่ชวนเด็กๆ และครอบครัวออกเดินทางเรียนรู้ศิลปวัฒนธรรมร่วมสมัยไปด้วยกัน',
          'รายละเอียดเสื้อ: เสื้อยืดสีครีม กุ๊นคอและปลายแขนสีสมอ เนื้อผ้า Cotton+Poly Comb No.32 นุ่มสบาย อยู่ทรงสวย พิมพ์สีเต็มด้านหน้า คมชัด สดใส'
        ],
        sizeChartType: 'SH06',
        defaultImages: {
          CRM: buildSh06Images()
        }
      },
      'IP-SH02': {
        designKey: 'IP-SH02',
        order: 2,
        displayName: 'พี่สหัส | OVERFLOW',
        subtitle: '',
        shortDescription:
          'ความสุขแบบเกินพอดี เมื่อเหล่ายักษ์วางเกราะ สวมสูท และปล่อยให้ค่ำคืนเป็นของพวกเขาเอง',
        artistNoteParagraphs: [
          'ผมชอบความเยอะของสหัสเดชะ เศียรซ้อน หลายมือ และซิลลูเอตที่อลังการจนแทบไม่มีที่ว่างให้ความพอดี ผมเลยอยากลองพาลูกพี่ใหญ่คนนี้ออกจากสนามรบ มาอยู่ในอีกพื้นที่หนึ่งที่เขาไม่ต้องใช้บารมีกับใคร — โต๊ะอาหาร',
          'สูทขาว โบว์แดง และบัลลังก์สีน้ำเงินตัดทอง กลายเป็นฉากของค่ำคืนที่เหล่ายักษ์ได้ใช้หลายมือไปกับความสุขแทนอาวุธ ทั้งชนแก้ว หยิบพิซซ่า และกินของอร่อยกับพวกพ้อง ผมจงใจเอาความคลาสสิกของดินเนอร์แบบตะวันตกมาชนกับความจัดจ้านของศิลปะไทย โดยมีนางวิเสทในลุคใหม่เข้ามาเติมความกวนให้วงเลี้ยง',
          'ลายเล็ก ๆ ที่อกซ้ายคือออเดิร์ฟ ส่วนด้านหลังคือเรื่องราวที่เฉลยว่าจานนั้นมาจากไหน ผมอยากให้คนดูสนุกกับการค้นพบรายละเอียดเหมือนเป็นแขกอีกคนในงานเลี้ยง เพราะบางครั้ง ตำนานก็ไม่ต้องยิ่งใหญ่ไปกว่าช่วงเวลาที่เราได้อยู่กับคนของเรา'
        ],
        sizeChartType: 'STANDARD_12_15',
        defaultImages: {
          BLK: buildV10Images('sh02-blk'),
          WHT: buildV10Images('sh02-wht')
        }
      },
      'IP-SH01': {
        designKey: 'IP-SH01',
        order: 3,
        displayName: 'พี่ทศ | FLOAT',
        subtitle: '',
        shortDescription:
          'ยักษ์ใหญ่ในวันที่ไม่ต้องยิ่งใหญ่ ปล่อยให้ความซน ความสุข และเด็กที่ยังอยู่ข้างในได้ออกมาเล่นอีกครั้ง',
        artistNoteParagraphs: [
          'ผมไม่ได้อยากให้ทศกัณฐ์เลิกเป็นยักษ์ แค่อยากให้เขามีวันหยุดจากการเป็นยักษ์บ้าง สำหรับผม เขาเป็นตัวละครที่โคตรจะมนุษย์ ทั้งความรัก ความดื้อรั้น และความเปราะบางที่ซ่อนอยู่ใต้เครื่องทรงอันยิ่งใหญ่ ผมเลยลองวางอาวุธในมือของเขาลง แล้วแทนที่ด้วยลูกโป่ง ธง KID’S Multi Arts Camp และรอยยิ้มที่ไม่ต้องห่วงหล่อ',
          'พี่ทศยังเป็นยักษ์ตัวเดิม เพียงแต่สีเขียวที่เคยขรึมถูกบิดให้สดขึ้นเป็นฟ้าอมเขียว สัดส่วนที่เคยสง่าถูกทอนให้ป้อมกลม แล้วปล่อยให้เขาลอยอยู่บนเมฆไทยอย่างสบายใจ รายละเอียดของชฎา ลายกนก และเครื่องทรงยังอยู่ตรงนั้น แต่วันนี้เขาไม่ต้องใช้ความน่าเกรงขามเพื่อบอกว่าเขาเป็นใคร',
          'งานชิ้นนี้เป็นพื้นที่เล็ก ๆ ให้ความเป็นเด็กในตัวเราได้กลับมาหายใจ และเป็นวิธีของผมในการพาศิลปะไทยออกมาเดินเล่นกับเด็ก ๆ อีกครั้ง'
        ],
        sizeChartType: 'STANDARD_12_15',
        defaultImages: {
          BLK: buildV10Images('sh01-blk'),
          WHT: buildV10Images('sh01-wht')
        }
      }
    },

    // ข้อมูลจำลองสำรอง (STAGING: คง Store_Status = CLOSED จนกว่าจะผ่าน UAT และเปิดรอบสาธารณะ)
    MOCK_DATA: {
      settings: {
        Store_Status: 'CLOSED',
        Delivery_Fee: 60,
        Free_Shipping_Min: 0,
        Free_Shipping_Min_Qty: 5,
        Promo_Active: 'TRUE',
        Promo_Scope: 'SH02,SH06',
        Promo_Mix_Mode: 'PER_ELIGIBLE_DESIGN',
        Bundle_Discount_Rule: '2:30,3:60,4:90,5+:18',
        Promo_Label: 'ส่วนลดชุดสุดคุ้ม (Family / Set)',
        Current_Preorder_Batch: 'BATCH-2026-02',
        QR_Image_URL: 'images/sys-qr-pay.png',
        Bank_Account_Info: 'UOB / 369 359 6260 / จักรพันธ์ กรัณฑรัตน์',
        Default_Terms:
          'กรุณาตรวจสอบรายละเอียดสี ขนาด และจำนวนสินค้าให้ถูกต้องก่อนยืนยันคำสั่งซื้อ'
      },
      products: MOCK_PRODUCTS
    }
  };
})();
