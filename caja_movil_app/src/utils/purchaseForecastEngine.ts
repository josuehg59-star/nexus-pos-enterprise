import type { Compra, KardexMovement, Product, Provider, Ticket } from '../store/database';
import { parseUniversalTimestamp } from './dateUtils';

export type ServiceLevel = '90' | '95' | '98';
export type RiskStatus = 'AGOTADO' | 'CRITICO' | 'REPONER' | 'OPTIMO' | 'SIN_VENTAS';
export type TrendDirection = 'CRECIENDO' | 'ESTABLE' | 'BAJANDO' | 'DESABASTO' | 'NUEVO' | 'ESPORADICO' | 'SIN_VENTAS';
export type AbcClass = 'A' | 'B' | 'C';

export interface ForecastConfig {
  analysisDays: number;
  coverageDays: number;
  leadTimeDays: number;
  serviceLevel: ServiceLevel;
  demandBoostPct: number;
  deductInTransit: boolean;
  includeNegados: boolean;
  rescueZeroStockOutages: boolean;
}

export interface ProductSalesIndex {
  byProductId: Map<number, {
    daily: Float64Array;
    total180: number;
    sold365d: number;
    activeMonths365d: number;
    lastSaleTs: number;
    revenue120: number;
    fromKardexFallback: boolean;
  }>;
  anchorTs: number;
  matchedTicketLines: number;
  recoveredByAltOrName: number;
  analyzedTicketsCount: number;
}

export interface ProductForecast {
  product: Product;
  supplier: string;
  soldInWindow: number;
  sold120d: number;
  sold365d: number;
  activeMonths365d: number;
  inStockMonthlyAvg: number;
  daysSinceLastSale: number | null;
  m1: number;
  m2: number;
  m3: number;
  m4: number;
  soldLast14d: number;
  soldLast7d: number;
  activeDays: number;
  maxDailySale: number;
  revenue120d: number;
  rawDailyAvg: number;
  baseProjectedDaily: number;
  projectedDaily: number;
  dailySigma: number;
  baseProjectedDemand: number;
  projectedDemand: number;
  baseSafetyStock: number;
  safetyStock: number;
  baseTargetStock: number;
  targetStock: number;
  currentStock: number;
  effectiveStock: number;
  parentBoxStockPieces: number;
  parentBoxLabel: string | null;
  hasNegativeStock: boolean;
  hasMissingCost: boolean;
  inTransitQty: number;
  negadoQty: number;
  baseCalculatedQty: number;
  calculatedQty: number;
  extraProjectionQty: number;
  daysOfStock: number;
  daysOfStockAfterOrder: number;
  risk: RiskStatus;
  trend: TrendDirection;
  trendPct: number;
  abcClass: AbcClass;
  stockoutProtected: boolean;
  prolongedStockoutRescued: boolean;
  isZeroStockNoRecentSales: boolean;
  isSporadicOutlier: boolean;
  recommendedMin: number;
  recommendedMax: number;
  minMaxOutdated: boolean;
  reason: string;
}

export interface SupplierCadenceInfo {
  avgGapDays: number | null;
  purchaseCount: number;
  lastPurchaseTs: number | null;
}

export interface SupplierPurchaseSummary {
  supplier: string;
  totalProducts: number;
  itemsToOrderCount: number;
  agotadosCount: number;
  criticosCount: number;
  reponerCount: number;
  zeroStockSilentCount: number;
  totalPieces: number;
  estimatedInvestment: number;
  detectedCadenceDays: number | null;
  lastPurchaseTs: number | null;
  urgencyScore: number;
}

export interface DemandScenarioComparison {
  boostPct: number;
  label: string;
  itemsCount: number;
  totalPieces: number;
  totalInvestment: number;
  extraPiecesVsBase: number;
  extraInvestmentVsBase: number;
}

const DAY_MS = 86_400_000;
const MAX_HISTORY_DAYS = 180;
const MAX_RESCUE_HISTORY_DAYS = 365;

const SERVICE_LEVEL_PARAMS: Record<ServiceLevel, { z: number; capRatio: number; label: string }> = {
  '90': { z: 1.28, capRatio: 0.45, label: '90% (Conservador)' },
  '95': { z: 1.65, capRatio: 0.60, label: '95% (Recomendado)' },
  '98': { z: 2.05, capRatio: 0.75, label: '98% (Máx. Protección)' }
};

export function getServiceLevelInfo(level: ServiceLevel) {
  return SERVICE_LEVEL_PARAMS[level] || SERVICE_LEVEL_PARAMS['95'];
}

export function buildProviderNameMap(providers: Provider[]): Map<string, string> {
  const map = new Map<string, string>();
  for (const p of providers) {
    if (!p?.name) continue;
    const upper = p.name.trim().toUpperCase();
    if (p.id !== undefined && p.id !== null) {
      map.set(String(p.id), upper);
    }
    map.set(upper, upper);
  }
  return map;
}

export function resolveProductSupplier(product: Product, provIdToName: Map<string, string>): string {
  const raw = String(
    product.supplier_id ??
    product.supplier ??
    product.proveedor ??
    product.supplier_name ??
    ''
  ).trim();

  if (!raw) return 'SIN PROVEEDOR';
  const exact = provIdToName.get(raw) || provIdToName.get(raw.toUpperCase());
  if (exact) return exact;
  return isNaN(Number(raw)) ? raw.toUpperCase() : 'SIN PROVEEDOR';
}

function isCancelledTicket(ticket: Ticket): boolean {
  const st = String(ticket.status || '').trim().toUpperCase();
  return st === 'CANCELADO' || st === 'DEVUELTO' || st === 'ANULADO';
}

function isServiceOrVirtualProduct(p: Product): boolean {
  if (!p.id || p.id < 0) return true;
  const status = String(p.status || 'ACTIVO').trim().toUpperCase();
  if (status === 'INACTIVO' || status === 'ELIMINADO' || status === 'DESCONTINUADO') return true;
  const cat = String(p.category || '').trim().toUpperCase();
  if (cat === 'RECARGAS' || cat === 'SERVICIOS') return true;
  return false;
}

export function buildSalesIndex(
  products: Product[],
  tickets: Ticket[],
  kardex: KardexMovement[],
  nowTs: number = Date.now()
): ProductSalesIndex {
  const prodBySku = new Map<string, Product>();
  const prodByAlt = new Map<string, Product>();
  const prodByName = new Map<string, Product>();
  const prodById = new Map<number, Product>();

  for (const p of products) {
    if (!p.id || p.id < 0) continue;
    prodById.set(p.id, p);

    const sku = String(p.sku || '').trim().toLowerCase();
    if (sku) prodBySku.set(sku, p);

    for (const altRaw of [p.barcode2, p.barcode3]) {
      if (!altRaw) continue;
      String(altRaw)
        .split(',')
        .map(x => x.trim().toLowerCase())
        .filter(Boolean)
        .forEach(code => {
          if (!prodByAlt.has(code)) prodByAlt.set(code, p);
        });
    }

    const nameKey = String(p.name || '').trim().toUpperCase();
    if (nameKey && !prodByName.has(nameKey)) prodByName.set(nameKey, p);
  }

  let latestTicketTs = 0;
  const parsedTicketTimestamps = new Float64Array(tickets.length);
  for (let i = 0; i < tickets.length; i++) {
    const t = tickets[i];
    if (isCancelledTicket(t)) {
      parsedTicketTimestamps[i] = 0;
      continue;
    }
    const ts = parseUniversalTimestamp(t.date);
    parsedTicketTimestamps[i] = ts;
    if (ts > latestTicketTs) latestTicketTs = ts;
  }

  const anchorTs = Math.max(nowTs, latestTicketTs);
  const cutoff180Ts = anchorTs - MAX_HISTORY_DAYS * DAY_MS;
  const cutoff365Ts = anchorTs - MAX_RESCUE_HISTORY_DAYS * DAY_MS;

  const byProductId = new Map<number, {
    daily: Float64Array;
    total180: number;
    sold365d: number;
    activeMonthsMask: number;
    lastSaleTs: number;
    revenue120: number;
    fromKardexFallback: boolean;
  }>();

  const getOrCreate = (productId: number, fromKardexFallback = false) => {
    let rec = byProductId.get(productId);
    if (!rec) {
      rec = {
        daily: new Float64Array(MAX_HISTORY_DAYS),
        total180: 0,
        sold365d: 0,
        activeMonthsMask: 0,
        lastSaleTs: 0,
        revenue120: 0,
        fromKardexFallback
      };
      byProductId.set(productId, rec);
    }
    return rec;
  };

  let matchedTicketLines = 0;
  let recoveredByAltOrName = 0;
  let analyzedTicketsCount = 0;

  for (let i = 0; i < tickets.length; i++) {
    const ts = parsedTicketTimestamps[i];
    if (!ts || ts < cutoff365Ts) continue;
    if (ts >= cutoff180Ts) analyzedTicketsCount++;

    const daysAgo = Math.max(0, Math.floor((anchorTs - ts) / DAY_MS));
    const monthBucket = Math.min(12, Math.floor(daysAgo / 30));
    const items = tickets[i].items;
    if (!Array.isArray(items) || items.length === 0) continue;

    for (let j = 0; j < items.length; j++) {
      const item = items[j];
      if (!item) continue;
      const rawQty = Number(item.cartQty ?? item.qty ?? item.quantity ?? 0);
      const retQty = Number(item.returnedQty || 0);
      const netQty = rawQty - retQty;
      if (netQty <= 0) continue;

      const skuKey = String(item.sku || '').trim().toLowerCase();
      let matchedProd: Product | undefined = skuKey ? prodBySku.get(skuKey) : undefined;
      let recovered = false;

      if (!matchedProd && skuKey) {
        matchedProd = prodByAlt.get(skuKey);
        if (matchedProd) recovered = true;
      }
      if (!matchedProd && item.name) {
        matchedProd = prodByName.get(String(item.name).trim().toUpperCase());
        if (matchedProd) recovered = true;
      }
      if (!matchedProd && item.id && Number(item.id) > 0) {
        const candidate = prodById.get(Number(item.id));
        if (candidate && (!item.name || String(candidate.name || '').trim().toUpperCase() === String(item.name).trim().toUpperCase())) {
          matchedProd = candidate;
          recovered = true;
        }
      }

      if (!matchedProd?.id) continue;
      if (daysAgo < MAX_HISTORY_DAYS) {
        matchedTicketLines++;
        if (recovered) recoveredByAltOrName++;
      }

      const rec = getOrCreate(matchedProd.id, false);
      rec.sold365d += netQty;
      rec.activeMonthsMask |= (1 << monthBucket);
      if (ts > rec.lastSaleTs) rec.lastSaleTs = ts;

      if (daysAgo < MAX_HISTORY_DAYS) {
        rec.daily[daysAgo] += netQty;
        rec.total180 += netQty;
        if (daysAgo < 120) {
          const unitPrice = Number(item.price ?? matchedProd.price ?? 0);
          const lineRev = Number(item.lineTotal) > 0 ? Number(item.lineTotal) : unitPrice * netQty;
          rec.revenue120 += lineRev;
        }
      }
    }
  }

  const kardexOnly = new Map<number, {
    daily: Float64Array;
    total180: number;
    sold365d: number;
    activeMonthsMask: number;
    lastSaleTs: number;
    revenue120: number;
  }>();

  for (const k of kardex) {
    const tipo = String(k.tipo || '').trim().toUpperCase();
    if (tipo !== 'SALIDA' && tipo !== 'VENTA') continue;

    const folioUp = String(k.folio || '').toUpperCase();
    const provUp = String(k.proveedor || '').toUpperCase();
    if (folioUp.startsWith('AUTO-CONV') || provUp.includes('AUTO-CONVERSI')) continue;

    const ts = parseUniversalTimestamp(k.fecha);
    if (!ts || ts < cutoff365Ts) continue;

    const qty = Number(k.cantidad || 0);
    if (qty <= 0) continue;

    const skuKey = String(k.sku || '').trim().toLowerCase();
    const matchedProd = (skuKey ? prodBySku.get(skuKey) || prodByAlt.get(skuKey) : undefined) ||
      (k.productName ? prodByName.get(String(k.productName).trim().toUpperCase()) : undefined);

    if (!matchedProd?.id) continue;
    if (byProductId.has(matchedProd.id)) continue;

    const daysAgo = Math.max(0, Math.floor((anchorTs - ts) / DAY_MS));
    const monthBucket = Math.min(12, Math.floor(daysAgo / 30));

    let kRec = kardexOnly.get(matchedProd.id);
    if (!kRec) {
      kRec = { daily: new Float64Array(MAX_HISTORY_DAYS), total180: 0, sold365d: 0, activeMonthsMask: 0, lastSaleTs: 0, revenue120: 0 };
      kardexOnly.set(matchedProd.id, kRec);
    }
    kRec.sold365d += qty;
    kRec.activeMonthsMask |= (1 << monthBucket);
    if (ts > kRec.lastSaleTs) kRec.lastSaleTs = ts;
    if (daysAgo < MAX_HISTORY_DAYS) {
      kRec.daily[daysAgo] += qty;
      kRec.total180 += qty;
      if (daysAgo < 120) {
        kRec.revenue120 += Number(k.total || (matchedProd.price || 0) * qty);
      }
    }
  }

  kardexOnly.forEach((val, prodId) => {
    byProductId.set(prodId, { ...val, fromKardexFallback: true });
  });

  const finalMap: ProductSalesIndex['byProductId'] = new Map();
  byProductId.forEach((rec, prodId) => {
    let bits = rec.activeMonthsMask;
    let activeMonths365d = 0;
    while (bits > 0) {
      activeMonths365d += bits & 1;
      bits >>= 1;
    }
    finalMap.set(prodId, {
      daily: rec.daily,
      total180: rec.total180,
      sold365d: rec.sold365d,
      activeMonths365d,
      lastSaleTs: rec.lastSaleTs,
      revenue120: rec.revenue120,
      fromKardexFallback: rec.fromKardexFallback
    });
  });

  return {
    byProductId: finalMap,
    anchorTs,
    matchedTicketLines,
    recoveredByAltOrName,
    analyzedTicketsCount
  };
}

export function detectSupplierCadences(compras: Compra[]): Map<string, SupplierCadenceInfo> {
  const byProv = new Map<string, number[]>();

  for (const c of compras) {
    const status = String(c.status || '').trim().toUpperCase();
    if (status !== 'COMPRA' && status !== 'RECIBIDA' && status !== 'SURTIDA') continue;
    const prov = String(c.provider || '').trim().toUpperCase();
    if (!prov || prov === 'TODOS LOS PROVEEDORES') continue;
    const ts = parseUniversalTimestamp(c.date);
    if (!ts) continue;

    let arr = byProv.get(prov);
    if (!arr) {
      arr = [];
      byProv.set(prov, arr);
    }
    arr.push(ts);
  }

  const result = new Map<string, SupplierCadenceInfo>();
  byProv.forEach((timestamps, prov) => {
    timestamps.sort((a, b) => a - b);
    const visitDays: number[] = [];
    for (const ts of timestamps) {
      if (visitDays.length === 0 || (ts - visitDays[visitDays.length - 1]) >= 0.5 * DAY_MS) {
        visitDays.push(ts);
      }
    }

    const gaps: number[] = [];
    for (let i = 1; i < visitDays.length; i++) {
      const gap = (visitDays[i] - visitDays[i - 1]) / DAY_MS;
      if (gap >= 0.5 && gap <= 45) gaps.push(gap);
    }

    let avgGapDays: number | null = null;
    if (gaps.length > 0) {
      const sortedGaps = [...gaps].sort((a, b) => a - b);
      const mid = Math.floor(sortedGaps.length / 2);
      const median = sortedGaps.length % 2 === 0
        ? (sortedGaps[mid - 1] + sortedGaps[mid]) / 2
        : sortedGaps[mid];
      avgGapDays = Math.max(1, Math.round(median));
    }

    result.set(prov, {
      avgGapDays,
      purchaseCount: visitDays.length,
      lastPurchaseTs: visitDays.length > 0 ? visitDays[visitDays.length - 1] : null
    });
  });

  return result;
}

export function buildInTransitMap(
  pendingOrders: Compra[],
  editingOrderId: number | null
): { bySku: Map<string, number>; byName: Map<string, number> } {
  const bySku = new Map<string, number>();
  const byName = new Map<string, number>();

  for (const ord of pendingOrders) {
    if (editingOrderId !== null && ord.id === editingOrderId) continue;
    for (const item of (ord.items || [])) {
      const qty = Number(item.qty || item.orderQty || 0);
      if (qty <= 0) continue;
      const sku = String(item.sku || '').trim().toLowerCase();
      const name = String(item.name || '').trim().toUpperCase();
      if (sku) bySku.set(sku, (bySku.get(sku) || 0) + qty);
      else if (name) byName.set(name, (byName.get(name) || 0) + qty);
    }
  }

  return { bySku, byName };
}

export function buildNegadosMap(negadosList: any[]): { bySku: Map<string, number>; byName: Map<string, number> } {
  const bySku = new Map<string, number>();
  const byName = new Map<string, number>();

  for (const item of (negadosList || [])) {
    const qty = Number(item.requested_qty || item.total_qty_needed || 1);
    if (qty <= 0) continue;
    const sku = String(item.sku || '').trim().toLowerCase();
    const name = String(item.name || '').trim().toUpperCase();
    if (sku && sku !== 'faltante') bySku.set(sku, (bySku.get(sku) || 0) + qty);
    if (name) byName.set(name, (byName.get(name) || 0) + qty);
  }

  return { bySku, byName };
}

export function computeForecasts(
  products: Product[],
  salesIndex: ProductSalesIndex,
  provIdToName: Map<string, string>,
  config: ForecastConfig,
  inTransitMap: { bySku: Map<string, number>; byName: Map<string, number> },
  negadosMap: { bySku: Map<string, number>; byName: Map<string, number> }
): ProductForecast[] {
  const analysisDays = Math.max(1, Math.min(MAX_HISTORY_DAYS, Math.round(config.analysisDays || 120)));
  const coverageDays = Math.max(1, Math.round(config.coverageDays || 15));
  const leadTimeDays = Math.max(0, Math.round(config.leadTimeDays || 0));
  const totalHorizonDays = coverageDays + leadTimeDays;
  const boostPct = Math.max(0, Math.min(100, Number(config.demandBoostPct) || 0));
  const boostMultiplier = 1 + boostPct / 100;
  const { z, capRatio } = getServiceLevelInfo(config.serviceLevel);

  const prodBySkuUpper = new Map<string, Product>();
  const prodByNameUpper = new Map<string, Product>();
  for (const p of products) {
    const skuUp = String(p.sku || '').trim().toUpperCase();
    if (skuUp) prodBySkuUpper.set(skuUp, p);
    const nameUp = String(p.name || '').trim().toUpperCase();
    if (nameUp) prodByNameUpper.set(nameUp, p);
  }

  const rawResults: ProductForecast[] = [];

  for (const p of products) {
    if (isServiceOrVirtualProduct(p)) continue;

    const supplier = resolveProductSupplier(p, provIdToName);
    const salesRec = p.id ? salesIndex.byProductId.get(p.id) : undefined;
    const daily = salesRec?.daily;
    const sold365d = salesRec?.sold365d || 0;
    const activeMonths365d = salesRec?.activeMonths365d || 0;
    const lastSaleTs = salesRec?.lastSaleTs || 0;
    const daysSinceLastSale = lastSaleTs > 0
      ? Math.max(0, Math.floor((salesIndex.anchorTs - lastSaleTs) / DAY_MS))
      : null;
    const inStockMonthlyAvg = activeMonths365d > 0 ? (sold365d / activeMonths365d) : 0;

    let m4 = 0, m3 = 0, m2 = 0, m1 = 0;
    let soldInWindow = 0;
    let soldLast14d = 0;
    let soldLast7d = 0;
    let activeDays = 0;
    let maxDailySale = 0;
    let secondMaxDailySale = 0;
    let oldestSaleDayInWindow = -1;

    if (daily) {
      const scanLimit = Math.max(120, analysisDays);
      for (let d = 0; d < scanLimit; d++) {
        const v = daily[d];
        if (v <= 0) continue;

        if (d < 30) m4 += v;
        else if (d < 60) m3 += v;
        else if (d < 90) m2 += v;
        else if (d < 120) m1 += v;

        if (d < 14) soldLast14d += v;
        if (d < 7) soldLast7d += v;

        if (d < analysisDays) {
          soldInWindow += v;
          activeDays++;
          oldestSaleDayInWindow = d;
          if (v >= maxDailySale) {
            secondMaxDailySale = maxDailySale;
            maxDailySale = v;
          } else if (v > secondMaxDailySale) {
            secondMaxDailySale = v;
          }
        }
      }
    }

    const sold120d = m1 + m2 + m3 + m4;
    const revenue120d = salesRec?.revenue120 || (sold120d * (p.price || 0));
    const currentStock = Number(p.stock || 0);
    const hasNegativeStock = currentStock < 0;
    const effectiveStock = Math.max(0, currentStock);
    const hasMissingCost = !p.cost || Number(p.cost) <= 0;

    let parentBoxStockPieces = 0;
    let parentBoxLabel: string | null = null;
    const parentTarget = String(p.parent_sku || p.caja_padre || '').trim().toUpperCase();
    const pzPerBox = Number(p.piezas_x_caja) || 0;
    if (parentTarget && pzPerBox > 0) {
      const parentProd = prodBySkuUpper.get(parentTarget) || prodByNameUpper.get(parentTarget);
      if (parentProd && parentProd.id !== p.id) {
        const parentBoxes = Math.max(0, Math.floor(Number(parentProd.stock) || 0));
        parentBoxStockPieces = parentBoxes * pzPerBox;
        parentBoxLabel = `${parentBoxes} caja(s) padre (${parentBoxStockPieces} pz)`;
      }
    }

    const skuKey = String(p.sku || '').trim().toLowerCase();
    const nameKey = String(p.name || '').trim().toUpperCase();
    const inTransitQty = (skuKey ? inTransitMap.bySku.get(skuKey) : undefined) || inTransitMap.byName.get(nameKey) || 0;
    const negadoQty = (skuKey ? negadosMap.bySku.get(skuKey) : undefined) || negadosMap.byName.get(nameKey) || 0;

    const isOutOfStockPhysically = (effectiveStock + parentBoxStockPieces) <= 0;
    const isZeroStockNoRecentSales = isOutOfStockPhysically && m4 === 0;

    const isSporadicOutlier =
      !isZeroStockNoRecentSales &&
      analysisDays >= 60 &&
      ((activeDays === 1 && maxDailySale >= 8) ||
        (activeDays <= 2 && maxDailySale >= 12 && maxDailySale >= Math.max(1, secondMaxDailySale) * 4));

    const isNewProduct =
      !isSporadicOutlier &&
      analysisDays >= 90 &&
      m1 === 0 &&
      m2 === 0 &&
      activeDays >= 3 &&
      oldestSaleDayInWindow >= 0 &&
      oldestSaleDayInWindow < 55;

    const effectiveDays = isNewProduct
      ? Math.max(14, oldestSaleDayInWindow + 1)
      : analysisDays;

    const rawDailyAvg = soldInWindow > 0 ? soldInWindow / effectiveDays : 0;

    let baseProjectedDaily = rawDailyAvg;
    let stockoutProtected = false;
    let prolongedStockoutRescued = false;
    let trend: TrendDirection = 'SIN_VENTAS';
    let trendPct = 0;

    if (soldInWindow > 0) {
      if (isSporadicOutlier) {
        baseProjectedDaily = Math.min(rawDailyAvg, Math.max(0.05, (soldInWindow * 0.5) / analysisDays));
        trend = 'ESPORADICO';
      } else if (isNewProduct) {
        baseProjectedDaily = soldInWindow / effectiveDays;
        trend = 'NUEVO';
      } else if (analysisDays >= 110) {
        baseProjectedDaily = (0.40 * (m4 / 30)) + (0.30 * (m3 / 30)) + (0.18 * (m2 / 30)) + (0.12 * (m1 / 30));

        const priorTwoMonthsDaily = (m2 + m3) / 60;
        if (effectiveStock <= 1 && priorTwoMonthsDaily > 0 && (m4 / 30) < priorTwoMonthsDaily * 0.55) {
          baseProjectedDaily = Math.max(baseProjectedDaily, priorTwoMonthsDaily * 0.88);
          stockoutProtected = true;
          trend = 'DESABASTO';
        }

        const recent60 = (m4 + m3) / 60;
        const older60 = (m2 + m1) / 60;
        if (older60 > 0) {
          trendPct = ((recent60 - older60) / older60) * 100;
          if (!stockoutProtected) {
            if (recent60 > older60 * 1.15 && sold120d >= 12) {
              const cappedRatio = Math.min(1.25, recent60 / older60);
              baseProjectedDaily *= 1 + (cappedRatio - 1) * 0.5;
              trend = 'CRECIENDO';
            } else if (recent60 < older60 * 0.80 && sold120d >= 8) {
              trend = 'BAJANDO';
            } else {
              trend = 'ESTABLE';
            }
          }
        } else {
          trend = 'CRECIENDO';
          trendPct = 100;
        }
      } else if (analysisDays >= 75) {
        baseProjectedDaily = (0.50 * (m4 / 30)) + (0.30 * (m3 / 30)) + (0.20 * (m2 / 30));
        const priorDaily = (m2 + m3) / 60;
        if (effectiveStock <= 1 && priorDaily > 0 && (m4 / 30) < priorDaily * 0.55) {
          baseProjectedDaily = Math.max(baseProjectedDaily, priorDaily * 0.88);
          stockoutProtected = true;
          trend = 'DESABASTO';
        } else if (m2 > 0) {
          trendPct = ((m4 - m2) / m2) * 100;
          trend = trendPct >= 15 ? 'CRECIENDO' : (trendPct <= -20 ? 'BAJANDO' : 'ESTABLE');
        } else {
          trend = 'ESTABLE';
        }
      } else if (analysisDays >= 14 && daily) {
        const half = Math.floor(analysisDays / 2);
        let recentHalf = 0, olderHalf = 0;
        for (let d = 0; d < analysisDays; d++) {
          if (d < half) recentHalf += daily[d];
          else olderHalf += daily[d];
        }
        const rRate = recentHalf / Math.max(1, half);
        const oRate = olderHalf / Math.max(1, analysisDays - half);
        baseProjectedDaily = 0.60 * rRate + 0.40 * oRate;
        if (effectiveStock <= 1 && oRate > 0 && rRate < oRate * 0.5) {
          baseProjectedDaily = Math.max(baseProjectedDaily, oRate * 0.88);
          stockoutProtected = true;
          trend = 'DESABASTO';
        } else if (oRate > 0) {
          trendPct = ((rRate - oRate) / oRate) * 100;
          trend = trendPct >= 15 ? 'CRECIENDO' : (trendPct <= -20 ? 'BAJANDO' : 'ESTABLE');
        } else {
          trend = 'ESTABLE';
        }
      } else {
        baseProjectedDaily = rawDailyAvg;
        trend = 'ESTABLE';
      }
    }

    if (
      config.rescueZeroStockOutages &&
      isOutOfStockPhysically &&
      sold365d > 0 &&
      daysSinceLastSale !== null &&
      daysSinceLastSale >= 25
    ) {
      const inStockDailyRate = inStockMonthlyAvg / 30;
      if (inStockDailyRate > baseProjectedDaily * 1.15 || soldInWindow === 0) {
        const rescueFactor = daysSinceLastSale > 120 ? 0.80 : 0.95;
        baseProjectedDaily = Math.max(baseProjectedDaily, inStockDailyRate * rescueFactor);
        prolongedStockoutRescued = true;
        stockoutProtected = true;
        trend = 'DESABASTO';
      }
    }

    let dailySigma = 0;
    if (daily && soldInWindow > 0) {
      const spikeCap = secondMaxDailySale > 0
        ? Math.max(secondMaxDailySale * 1.5, rawDailyAvg * 4, 3)
        : Math.max(rawDailyAvg * 4, 2);

      let sumCapped = 0;
      for (let d = 0; d < effectiveDays; d++) {
        sumCapped += Math.min(daily[d], spikeCap);
      }
      const cappedMean = sumCapped / effectiveDays;

      let sumSq = 0;
      for (let d = 0; d < effectiveDays; d++) {
        const val = Math.min(daily[d], spikeCap);
        const diff = val - cappedMean;
        sumSq += diff * diff;
      }
      dailySigma = Math.sqrt(sumSq / Math.max(1, effectiveDays - 1));
    } else if (prolongedStockoutRescued && baseProjectedDaily > 0) {
      dailySigma = Math.sqrt(baseProjectedDaily);
    }

    const hasDemandSignal = soldInWindow > 0 || prolongedStockoutRescued;

    const computeTarget = (dailyRate: number, sigmaVal: number) => {
      if (!hasDemandSignal || dailyRate <= 0) return { demand: 0, safety: 0, target: 0 };
      const demand = dailyRate * totalHorizonDays;
      let safety = 0;
      if (isSporadicOutlier || (!prolongedStockoutRescued && soldInWindow < 4 && analysisDays >= 60)) {
        safety = Math.min(1, demand * 0.45);
      } else {
        const rawSafety = z * sigmaVal * Math.sqrt(totalHorizonDays);
        safety = Math.min(rawSafety, Math.max(1, demand * capRatio));
      }
      let target = Math.ceil(demand + safety);
      if (prolongedStockoutRescued && target < 2 && sold365d >= 2) {
        target = 2;
      }
      return { demand, safety, target };
    };

    const baseCalc = computeTarget(baseProjectedDaily, dailySigma);
    const projectedDaily = baseProjectedDaily * boostMultiplier;
    const boostedCalc = boostPct > 0
      ? computeTarget(projectedDaily, dailySigma * Math.sqrt(boostMultiplier))
      : baseCalc;

    const availableStock = effectiveStock + parentBoxStockPieces + (config.deductInTransit ? inTransitQty : 0);

    let baseCalculatedQty = Math.max(0, baseCalc.target - availableStock);
    let calculatedQty = Math.max(0, boostedCalc.target - availableStock);

    if (config.includeNegados && negadoQty > 0) {
      const negadoNeed = Math.max(0, negadoQty - availableStock);
      if (negadoNeed > baseCalculatedQty) baseCalculatedQty = negadoNeed;
      if (negadoNeed > calculatedQty) calculatedQty = negadoNeed;
    }

    const extraProjectionQty = Math.max(0, calculatedQty - baseCalculatedQty);

    const daysOfStock = baseProjectedDaily > 0 ? (availableStock / baseProjectedDaily) : Infinity;
    const daysOfStockAfterOrder = baseProjectedDaily > 0
      ? ((availableStock + calculatedQty) / baseProjectedDaily)
      : Infinity;

    let risk: RiskStatus = 'SIN_VENTAS';
    if (hasDemandSignal || (config.includeNegados && negadoQty > 0)) {
      if (isOutOfStockPhysically && (!config.deductInTransit || inTransitQty <= 0)) {
        risk = 'AGOTADO';
      } else if (daysOfStock <= Math.max(2, leadTimeDays + 1.5)) {
        risk = 'CRITICO';
      } else if (calculatedQty > 0 || daysOfStock < totalHorizonDays) {
        risk = 'REPONER';
      } else {
        risk = 'OPTIMO';
      }
    }

    const reorderHorizon = Math.max(2, leadTimeDays + 2);
    const reorderSafety = hasDemandSignal && !isSporadicOutlier
      ? Math.min(z * dailySigma * Math.sqrt(reorderHorizon), Math.max(1, projectedDaily * reorderHorizon * 0.6))
      : 0;
    const recommendedMin = hasDemandSignal
      ? Math.max(1, Math.ceil(projectedDaily * reorderHorizon + reorderSafety))
      : (p.min_stock ?? 1);
    const recommendedMax = hasDemandSignal
      ? Math.max(recommendedMin + 1, boostedCalc.target)
      : (p.max_stock ?? 2);

    const currentMin = p.min_stock ?? 1;
    const currentMax = p.max_stock ?? 10;
    const minMaxOutdated = (sold120d >= 4 || prolongedStockoutRescued) && !isSporadicOutlier && (
      currentMax < Math.ceil(recommendedMax * 0.75) ||
      currentMin < Math.floor(recommendedMin * 0.60) ||
      currentMax < recommendedMin
    );

    let reason = isOutOfStockPhysically
      ? 'Stock en 0 sin historial de ventas en los últimos 12 meses'
      : 'Sin ventas registradas en el periodo';

    if (prolongedStockoutRescued) {
      reason = `En faltante hace ${daysSinceLastSale}d · Cuando tenía stock vendía ~${inStockMonthlyAvg.toFixed(1)}/mes (${sold365d} pz en ${activeMonths365d}m)`;
    } else if (soldInWindow > 0) {
      const parts: string[] = [];
      if (risk === 'AGOTADO') parts.push('AGOTADO con demanda activa');
      else if (risk === 'CRITICO') parts.push(`Solo ${daysOfStock.toFixed(1)} días de stock`);
      else if (risk === 'REPONER') parts.push(`Cubre ${daysOfStock.toFixed(1)}d (meta ${totalHorizonDays}d)`);
      else parts.push(`Stock saludable (${daysOfStock >= 99 ? '+99' : daysOfStock.toFixed(0)}d)`);

      if (isSporadicOutlier) parts.push('venta esporádica amortiguada');
      else if (stockoutProtected) parts.push('protegido por posible desabasto reciente');
      else if (trend === 'CRECIENDO') parts.push('demanda en aumento');
      else if (trend === 'NUEVO') parts.push(`producto reciente (${effectiveDays}d)`);

      if (extraProjectionQty > 0) parts.push(`+${extraProjectionQty} pz por escenario +${boostPct}%`);
      if (config.includeNegados && negadoQty > 0) parts.push(`+${negadoQty} pedido en caja F4`);
      reason = parts.join(' · ');
    } else if (config.includeNegados && negadoQty > 0) {
      reason = `Solicitado en caja (F4): ${negadoQty} pz sin stock`;
    }

    rawResults.push({
      product: p,
      supplier,
      soldInWindow,
      sold120d,
      sold365d,
      activeMonths365d,
      inStockMonthlyAvg,
      daysSinceLastSale,
      m1,
      m2,
      m3,
      m4,
      soldLast14d,
      soldLast7d,
      activeDays,
      maxDailySale,
      revenue120d,
      rawDailyAvg,
      baseProjectedDaily,
      projectedDaily,
      dailySigma,
      baseProjectedDemand: baseCalc.demand,
      projectedDemand: boostedCalc.demand,
      baseSafetyStock: baseCalc.safety,
      safetyStock: boostedCalc.safety,
      baseTargetStock: baseCalc.target,
      targetStock: boostedCalc.target,
      currentStock,
      effectiveStock,
      parentBoxStockPieces,
      parentBoxLabel,
      hasNegativeStock,
      hasMissingCost,
      inTransitQty,
      negadoQty,
      baseCalculatedQty,
      calculatedQty,
      extraProjectionQty,
      daysOfStock,
      daysOfStockAfterOrder,
      risk,
      trend,
      trendPct,
      abcClass: 'C',
      stockoutProtected,
      prolongedStockoutRescued,
      isZeroStockNoRecentSales,
      isSporadicOutlier,
      recommendedMin,
      recommendedMax,
      minMaxOutdated,
      reason
    });
  }

  const totalRevenue = rawResults.reduce((s, r) => s + r.revenue120d, 0);
  if (totalRevenue > 0) {
    const byRev = [...rawResults].sort((a, b) => b.revenue120d - a.revenue120d);
    let cumulative = 0;
    for (const item of byRev) {
      if (item.revenue120d <= 0) {
        item.abcClass = 'C';
        continue;
      }
      const shareBefore = cumulative / totalRevenue;
      cumulative += item.revenue120d;
      if (shareBefore < 0.80) item.abcClass = 'A';
      else if (shareBefore < 0.95) item.abcClass = 'B';
      else item.abcClass = 'C';
    }
  }

  return rawResults;
}

export function computeDemandScenarios(
  forecasts: ProductForecast[],
  config: ForecastConfig,
  boostLevels: { pct: number; label: string }[] = [
    { pct: 0, label: 'Normal (Base 4M)' },
    { pct: 10, label: '+10% Preventivo' },
    { pct: 20, label: '+20% Quincena / Pico' },
    { pct: 35, label: '+35% Temporada Alta' }
  ]
): DemandScenarioComparison[] {
  const totalHorizonDays = Math.max(1, Math.round(config.coverageDays || 15)) + Math.max(0, Math.round(config.leadTimeDays || 0));
  const { z, capRatio } = getServiceLevelInfo(config.serviceLevel);

  let basePieces = 0;
  let baseInvestment = 0;

  const computed = boostLevels.map(({ pct, label }) => {
    const mult = 1 + pct / 100;
    let itemsCount = 0;
    let totalPieces = 0;
    let totalInvestment = 0;

    for (const f of forecasts) {
      const available = f.effectiveStock + f.parentBoxStockPieces + (config.deductInTransit ? f.inTransitQty : 0);
      let qty = 0;
      const hasSignal = f.soldInWindow > 0 || f.prolongedStockoutRescued;
      if (hasSignal && f.baseProjectedDaily > 0) {
        const rate = f.baseProjectedDaily * mult;
        const demand = rate * totalHorizonDays;
        let safety = 0;
        if (f.isSporadicOutlier || (!f.prolongedStockoutRescued && f.soldInWindow < 4 && config.analysisDays >= 60)) {
          safety = Math.min(1, demand * 0.45);
        } else {
          const rawSafety = z * (f.dailySigma * Math.sqrt(mult)) * Math.sqrt(totalHorizonDays);
          safety = Math.min(rawSafety, Math.max(1, demand * capRatio));
        }
        let target = Math.ceil(demand + safety);
        if (f.prolongedStockoutRescued && target < 2 && f.sold365d >= 2) target = 2;
        qty = Math.max(0, target - available);
      }
      if (config.includeNegados && f.negadoQty > 0) {
        qty = Math.max(qty, Math.max(0, f.negadoQty - available));
      }
      if (qty > 0) {
        itemsCount++;
        totalPieces += qty;
        totalInvestment += qty * (f.product.cost || 0);
      }
    }

    if (pct === 0) {
      basePieces = totalPieces;
      baseInvestment = totalInvestment;
    }

    return {
      boostPct: pct,
      label,
      itemsCount,
      totalPieces,
      totalInvestment,
      extraPiecesVsBase: 0,
      extraInvestmentVsBase: 0
    };
  });

  return computed.map(c => ({
    ...c,
    extraPiecesVsBase: Math.max(0, c.totalPieces - basePieces),
    extraInvestmentVsBase: Math.max(0, c.totalInvestment - baseInvestment)
  }));
}

export function buildSupplierSummaries(
  allForecasts: ProductForecast[],
  cadences: Map<string, SupplierCadenceInfo>
): SupplierPurchaseSummary[] {
  const map = new Map<string, SupplierPurchaseSummary>();

  for (const f of allForecasts) {
    let entry = map.get(f.supplier);
    if (!entry) {
      const cad = cadences.get(f.supplier);
      entry = {
        supplier: f.supplier,
        totalProducts: 0,
        itemsToOrderCount: 0,
        agotadosCount: 0,
        criticosCount: 0,
        reponerCount: 0,
        zeroStockSilentCount: 0,
        totalPieces: 0,
        estimatedInvestment: 0,
        detectedCadenceDays: cad?.avgGapDays ?? null,
        lastPurchaseTs: cad?.lastPurchaseTs ?? null,
        urgencyScore: 0
      };
      map.set(f.supplier, entry);
    }

    entry.totalProducts++;
    if (f.risk === 'AGOTADO') entry.agotadosCount++;
    else if (f.risk === 'CRITICO') entry.criticosCount++;
    else if (f.risk === 'REPONER') entry.reponerCount++;
    if (f.isZeroStockNoRecentSales) entry.zeroStockSilentCount++;

    if (f.calculatedQty > 0) {
      entry.itemsToOrderCount++;
      entry.totalPieces += f.calculatedQty;
      entry.estimatedInvestment += f.calculatedQty * (f.product.cost || 0);
      const abcWeight = f.abcClass === 'A' ? 3 : f.abcClass === 'B' ? 1.5 : 1;
      const riskWeight = f.risk === 'AGOTADO' ? 10 : f.risk === 'CRITICO' ? 5 : 1;
      entry.urgencyScore += abcWeight * riskWeight;
    }
  }

  return Array.from(map.values()).sort(
    (a, b) => b.urgencyScore - a.urgencyScore || b.estimatedInvestment - a.estimatedInvestment
  );
}
