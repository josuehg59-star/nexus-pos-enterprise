import { useState, useMemo, useEffect } from 'react';
import {
  BrainCircuit, Truck, ShoppingCart, AlertTriangle, Search, Plus, Trash2,
  TrendingUp, TrendingDown, Package, FileSpreadsheet, MessageCircle, Printer,
  Filter, FileText, Edit3, X, ShieldCheck, Sparkles, Clock, RotateCcw, Building2, Flame
} from 'lucide-react';
import { useLiveQuery } from 'dexie-react-hooks';
import { db } from '../store/database';
import type { Product } from '../store/database';
import * as XLSX from 'xlsx-js-style';
import { useSettings } from '../store/useSettings';
import { notifyDataMutation } from '../store/backup';
import {
  buildInTransitMap,
  buildNegadosMap,
  buildProviderNameMap,
  buildSalesIndex,
  buildSupplierSummaries,
  computeDemandScenarios,
  computeForecasts,
  detectSupplierCadences,
  resolveProductSupplier,
  type ProductForecast,
  type ServiceLevel
} from '../utils/purchaseForecastEngine';

type Mode = 'ESTADISTICAS' | 'MINMAX' | 'MANUAL';
type QuickFilter = 'ALL' | 'TO_ORDER' | 'URGENT' | 'ZERO_SILENT' | 'CLASS_A';

interface SupplierPref {
  coverageDays: number;
  leadTimeDays: number;
  serviceLevel: ServiceLevel;
  demandBoostPct?: number;
}

const SUPPLIER_PREFS_KEY = 'nexus_pos_supplier_forecast_prefs_v1';

function loadSupplierPrefs(): Record<string, SupplierPref> {
  try {
    const raw = localStorage.getItem(SUPPLIER_PREFS_KEY);
    if (raw) return JSON.parse(raw);
  } catch {}
  return {};
}

export default function SmartPurchasing() {
  const [mode, setMode] = useState<Mode>('ESTADISTICAS');
  const [providerFilter, setProviderFilter] = useState('TODOS LOS PROVEEDORES');

  // ESTADISTICAS (4-Month Anti-Desabasto Engine) State
  const [daysToAnalyze, setDaysToAnalyze] = useState(120); // Default: 4 meses (120 días)
  const [daysToCover, setDaysToCover] = useState(15);
  const [leadTimeDays, setLeadTimeDays] = useState(2);
  const [serviceLevel, setServiceLevel] = useState<ServiceLevel>('95');
  const [demandBoostPct, setDemandBoostPct] = useState(0); // Escenario "por si se vende más" (+0%, +10%, +20%, +35%)
  const [deductInTransit, setDeductInTransit] = useState(true);
  const [includeNegados, setIncludeNegados] = useState(true);
  const [rescueZeroStockOutages, setRescueZeroStockOutages] = useState(true); // Rescata productos en 0 que llevan >30d sin mov por faltante
  const [showAllForSupplier, setShowAllForSupplier] = useState(false);
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('TO_ORDER');
  const [listSearch, setListSearch] = useState('');
  const [showSupplierOverviewModal, setShowSupplierOverviewModal] = useState(false);
  const [supplierPrefs, setSupplierPrefs] = useState<Record<string, SupplierPref>>(() => loadSupplierPrefs());

  // MANUAL State
  const [manualSearch, setManualSearch] = useState('');
  const [manualCart, setManualCart] = useState<(Product & { orderQty: number })[]>([]);

  // NEGADOS / FALTANTES STATE (F4 en Caja)
  const [negadosList, setNegadosList] = useState<any[]>([]);

  // Cantidades editadas manualmente separadas por modo (evita fugas entre Estadísticas y Mín/Máx)
  const [customQtyByMode, setCustomQtyByMode] = useState<Record<'ESTADISTICAS' | 'MINMAX', Record<number, number>>>({
    ESTADISTICAS: {},
    MINMAX: {}
  });

  // EDIT & MODAL State
  const [editingOrderId, setEditingOrderId] = useState<number | null>(null);
  const [editingFolio, setEditingFolio] = useState<string>('');
  const [showSavedOrdersModal, setShowSavedOrdersModal] = useState<boolean>(false);
  const [savedOrdersSearch, setSavedOrdersSearch] = useState<string>('');
  const [ordersTab, setOrdersTab] = useState<'PENDIENTES' | 'RECIBIDAS'>('PENDIENTES');
  const [isLoaded, setIsLoaded] = useState(false);
  const [isCalibrating, setIsCalibrating] = useState(false);
  const [toastMsg, setToastMsg] = useState<string | null>(null);

  const showToast = (msg: string, duration = 3500) => {
    setToastMsg(msg);
    setTimeout(() => setToastMsg(prev => (prev === msg ? null : prev)), duration);
  };

  // Dexie Data
  const products = useLiveQuery(() => db.products.toArray()) || [];
  const kardex = useLiveQuery(() => db.kardex.toArray()) || [];
  const tickets = useLiveQuery(() => db.tickets.toArray()) || [];
  const providers = useLiveQuery(() => db.providers.toArray()) || [];
  const savedCompras = useLiveQuery(() => db.compras.toArray()) || [];

  const loadNegados = async () => {
    try {
      const local = JSON.parse(localStorage.getItem('nexus_productos_negados') || '[]');
      if (Array.isArray(local) && local.length > 0) {
        setNegadosList(local);
        return;
      }
    } catch {}

    try {
      const res = await fetch('http://127.0.0.1:3002/api/negados');
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          setNegadosList(data);
          localStorage.setItem('nexus_productos_negados', JSON.stringify(data));
        }
      }
    } catch {}
  };

  useEffect(() => {
    loadNegados();
  }, [mode]);

  // Restaurar borrador de Orden de Compra al cargar
  useEffect(() => {
    const savedDraft = localStorage.getItem('nexus_pos_oc_draft');
    if (savedDraft) {
      try {
        const draft = JSON.parse(savedDraft);
        if (draft.manualCart && Array.isArray(draft.manualCart)) setManualCart(draft.manualCart);
        if (draft.customQtyByMode && typeof draft.customQtyByMode === 'object') {
          setCustomQtyByMode({
            ESTADISTICAS: draft.customQtyByMode.ESTADISTICAS || {},
            MINMAX: draft.customQtyByMode.MINMAX || {}
          });
        }
        if (draft.mode) setMode(draft.mode);
        if (draft.providerFilter) setProviderFilter(draft.providerFilter);
        if (draft.editingOrderId !== undefined) setEditingOrderId(draft.editingOrderId);
        if (draft.editingFolio) setEditingFolio(draft.editingFolio);
      } catch (e) {
        console.error('Error cargando borrador OC:', e);
      }
    }
    setIsLoaded(true);
  }, []);

  // Persistir borrador ante cambios
  useEffect(() => {
    if (!isLoaded) return;
    const hasEdits =
      manualCart.length > 0 ||
      Object.keys(customQtyByMode.ESTADISTICAS).length > 0 ||
      Object.keys(customQtyByMode.MINMAX).length > 0 ||
      editingOrderId !== null;

    if (hasEdits) {
      localStorage.setItem('nexus_pos_oc_draft', JSON.stringify({
        manualCart,
        customQtyByMode,
        mode,
        providerFilter,
        editingOrderId,
        editingFolio
      }));
    } else {
      localStorage.removeItem('nexus_pos_oc_draft');
    }
  }, [manualCart, customQtyByMode, mode, providerFilter, editingOrderId, editingFolio, isLoaded]);

  // Guardar preferencias de cobertura / lead time / nivel de servicio / proyección por proveedor
  const persistCurrentSupplierPref = (
    nextCov: number,
    nextLead: number,
    nextSL: ServiceLevel,
    nextBoost = demandBoostPct,
    prov = providerFilter
  ) => {
    if (!prov || prov === 'TODOS LOS PROVEEDORES') return;
    const updated = {
      ...supplierPrefs,
      [prov]: { coverageDays: nextCov, leadTimeDays: nextLead, serviceLevel: nextSL, demandBoostPct: nextBoost }
    };
    setSupplierPrefs(updated);
    try {
      localStorage.setItem(SUPPLIER_PREFS_KEY, JSON.stringify(updated));
    } catch {}
  };

  // Mapeo Proveedor ID -> Nombre
  const provIdToName = useMemo(() => buildProviderNameMap(providers), [providers]);

  // Proveedores Únicos
  const uniqueProviders = useMemo(() => {
    const set = new Set<string>();
    set.add('TODOS LOS PROVEEDORES');
    providers.forEach(p => {
      if (p.name) set.add(p.name.trim().toUpperCase());
    });
    products.forEach(p => {
      const resolved = resolveProductSupplier(p, provIdToName);
      if (resolved && resolved !== 'SIN PROVEEDOR') set.add(resolved);
    });
    return Array.from(set).sort((a, b) => {
      if (a === 'TODOS LOS PROVEEDORES') return -1;
      if (b === 'TODOS LOS PROVEEDORES') return 1;
      return a.localeCompare(b);
    });
  }, [providers, products, provIdToName]);

  // Órdenes pendientes de pedir / en tránsito
  const pendingOrders = useMemo(() => {
    return savedCompras.filter(c => {
      if (c.status === 'COMPRA' || c.status === 'RECIBIDA' || c.status === 'SURTIDA' || c.status === 'DEVOLUCION') {
        return false;
      }
      return c.status === 'ORDEN' || c.status === 'PENDIENTE' || (!c.status && String(c.folio || '').startsWith('OC-'));
    });
  }, [savedCompras]);

  const receivedOrders = useMemo(() => {
    return savedCompras.filter(c => c.status === 'RECIBIDA' || c.status === 'SURTIDA');
  }, [savedCompras]);

  // 1. Índice diario de ventas (1 sola pasada sobre tickets + kardex fallback limpio)
  const salesIndex = useMemo(() => {
    return buildSalesIndex(products, tickets, kardex);
  }, [products, tickets, kardex]);

  // 2. Detección automática de frecuencia de visita por proveedor desde compras históricas
  const supplierCadences = useMemo(() => detectSupplierCadences(savedCompras), [savedCompras]);

  // Al cambiar de proveedor, restaurar preferencias guardadas (o sugerir cobertura acorde a su frecuencia)
  const handleSelectProvider = (nextProv: string) => {
    setProviderFilter(nextProv);
    const saved = supplierPrefs[nextProv];
    if (saved) {
      setDaysToCover(saved.coverageDays);
      setLeadTimeDays(saved.leadTimeDays);
      setServiceLevel(saved.serviceLevel);
      setDemandBoostPct(saved.demandBoostPct ?? 0);
    }
  };

  // 3. Mapas de pedidos en tránsito y faltantes F4 en caja
  const inTransitMap = useMemo(
    () => buildInTransitMap(pendingOrders, editingOrderId),
    [pendingOrders, editingOrderId]
  );
  const negadosMap = useMemo(() => buildNegadosMap(negadosList), [negadosList]);

  // 4. Proyección completa de 4 meses para TODOS los productos (instantánea al cambiar sliders)
  const forecastConfig = useMemo(() => ({
    analysisDays: daysToAnalyze,
    coverageDays: daysToCover,
    leadTimeDays,
    serviceLevel,
    demandBoostPct,
    deductInTransit,
    includeNegados,
    rescueZeroStockOutages
  }), [daysToAnalyze, daysToCover, leadTimeDays, serviceLevel, demandBoostPct, deductInTransit, includeNegados, rescueZeroStockOutages]);

  const allForecasts = useMemo(() => {
    return computeForecasts(
      products,
      salesIndex,
      provIdToName,
      forecastConfig,
      inTransitMap,
      negadosMap
    );
  }, [products, salesIndex, provIdToName, forecastConfig, inTransitMap, negadosMap]);

  // Mapa rápido productId -> forecast (útil también en Opción 2 Mín/Máx para validar)
  const forecastByProductId = useMemo(() => {
    const map = new Map<number, ProductForecast>();
    allForecasts.forEach(f => {
      if (f.product.id) map.set(f.product.id, f);
    });
    return map;
  }, [allForecasts]);

  // 5. Resumen agrupado por proveedor (Semáforo Anti-Desabasto)
  const supplierSummaries = useMemo(
    () => buildSupplierSummaries(allForecasts, supplierCadences),
    [allForecasts, supplierCadences]
  );

  const urgentSuppliersCount = useMemo(
    () => supplierSummaries.filter(s => s.agotadosCount > 0 || s.criticosCount > 0).length,
    [supplierSummaries]
  );

  const currentSupplierCadence = providerFilter !== 'TODOS LOS PROVEEDORES'
    ? supplierCadences.get(providerFilter.trim().toUpperCase())
    : undefined;

  // Filtrado de productos por proveedor
  const filteredProducts = useMemo(() => {
    if (providerFilter === 'TODOS LOS PROVEEDORES') return products;
    const targetProv = providerFilter.trim().toUpperCase();
    return products.filter(p => resolveProductSupplier(p, provIdToName) === targetProv);
  }, [products, providerFilter, provIdToName]);

  // Forecasts filtrados por proveedor actual
  const providerForecasts = useMemo(() => {
    if (providerFilter === 'TODOS LOS PROVEEDORES') return allForecasts;
    const targetProv = providerFilter.trim().toUpperCase();
    return allForecasts.filter(f => f.supplier === targetProv);
  }, [allForecasts, providerFilter]);

  // KPIs del proveedor actual
  const providerKpis = useMemo(() => {
    let agotados = 0, criticos = 0, reponer = 0, outdatedMinMax = 0, negadosMatch = 0, zeroSilent = 0, zeroNeverSold = 0;
    for (const f of providerForecasts) {
      if (f.risk === 'AGOTADO') agotados++;
      else if (f.risk === 'CRITICO') criticos++;
      else if (f.risk === 'REPONER') reponer++;
      if (f.minMaxOutdated) outdatedMinMax++;
      if (f.negadoQty > 0) negadosMatch++;
      if (f.isZeroStockNoRecentSales) {
        zeroSilent++;
        if (f.calculatedQty === 0) zeroNeverSold++;
      }
    }
    return { agotados, criticos, reponer, outdatedMinMax, negadosMatch, zeroSilent, zeroNeverSold };
  }, [providerForecasts]);

  // Simulador interactivo de escenarios "¿Y si se vende más?" (Base, +10%, +20%, +35%)
  const demandScenarios = useMemo(
    () => computeDemandScenarios(providerForecasts, forecastConfig),
    [providerForecasts, forecastConfig]
  );

  // OPCIÓN 1: Lista sugerida por Análisis 4 Meses + Anti-Desabasto
  const statSuggestions = useMemo(() => {
    if (mode !== 'ESTADISTICAS') return [];

    const riskPriority: Record<string, number> = {
      AGOTADO: 0,
      CRITICO: 1,
      REPONER: 2,
      OPTIMO: 3,
      SIN_VENTAS: 4
    };
    const q = listSearch.trim().toLowerCase();
    const customMap = customQtyByMode.ESTADISTICAS;

    const list = providerForecasts
      .map(f => {
        const customQty = f.product.id !== undefined ? customMap[f.product.id] : undefined;
        const orderQty = customQty !== undefined ? customQty : f.calculatedQty;
        return {
          ...f.product,
          forecast: f,
          sold: f.soldInWindow,
          dailyAverage: f.projectedDaily,
          calculatedQty: f.calculatedQty,
          orderQty,
          isManuallyEdited: customQty !== undefined && customQty !== f.calculatedQty
        };
      })
      .filter(item => {
        if (q) {
          const hit =
            String(item.name || '').toLowerCase().includes(q) ||
            String(item.sku || '').toLowerCase().includes(q) ||
            String(item.barcode2 || '').toLowerCase().includes(q);
          if (!hit) return false;
        }
        if (quickFilter === 'URGENT') {
          return item.forecast.risk === 'AGOTADO' || item.forecast.risk === 'CRITICO';
        }
        if (quickFilter === 'ZERO_SILENT') {
          return item.forecast.isZeroStockNoRecentSales;
        }
        if (quickFilter === 'CLASS_A') {
          return item.forecast.abcClass === 'A';
        }
        if (quickFilter === 'TO_ORDER' && !showAllForSupplier) {
          return item.orderQty > 0 || item.forecast.risk === 'AGOTADO' || item.forecast.risk === 'CRITICO';
        }
        if (!showAllForSupplier) {
          return item.orderQty > 0 || item.forecast.sold120d > 0 || item.forecast.prolongedStockoutRescued || item.forecast.negadoQty > 0;
        }
        return true;
      });

    return list.sort((a, b) => {
      // Primero por riesgo real de desabasto, luego por cantidad a pedir y volumen 4M
      const rDiff = (riskPriority[a.forecast.risk] ?? 9) - (riskPriority[b.forecast.risk] ?? 9);
      if (rDiff !== 0) return rDiff;
      if (b.orderQty !== a.orderQty) return b.orderQty - a.orderQty;
      return b.forecast.sold120d - a.forecast.sold120d;
    });
  }, [mode, providerForecasts, customQtyByMode.ESTADISTICAS, showAllForSupplier, quickFilter, listSearch]);

  // OPCIÓN 2: SUGERENCIAS MÍN / MÁX (con validación contra ventas de 4 meses y sin fuga de ediciones)
  const minMaxSuggestions = useMemo(() => {
    if (mode !== 'MINMAX') return [];

    const q = listSearch.trim().toLowerCase();
    const customMap = customQtyByMode.MINMAX;
    const list: any[] = [];

    for (const p of filteredProducts) {
      if (!p.id || p.id < 0) continue;
      if (q) {
        const hit =
          String(p.name || '').toLowerCase().includes(q) ||
          String(p.sku || '').toLowerCase().includes(q);
        if (!hit) continue;
      }

      const min = p.min_stock !== undefined && p.min_stock !== null ? Number(p.min_stock) : 5;
      const rawMax = p.max_stock !== undefined && p.max_stock !== null ? Number(p.max_stock) : Math.max(10, min * 2);
      const max = Math.max(min, rawMax);
      const effectiveStock = Math.max(0, Number(p.stock || 0));

      // Solo sugiere comprar si el stock actual está en o por debajo del mínimo
      const calculatedQty = p.stock <= min ? Math.max(0, max - effectiveStock) : 0;
      const customQty = customMap[p.id];
      const orderQty = customQty !== undefined ? customQty : calculatedQty;
      const forecast = forecastByProductId.get(p.id);

      if (p.stock <= min || orderQty > 0 || showAllForSupplier) {
        list.push({
          ...p,
          min,
          max,
          forecast,
          calculatedQty,
          orderQty,
          isManuallyEdited: customQty !== undefined && customQty !== calculatedQty
        });
      }
    }

    return list.sort((a, b) => {
      // Primero los que requieren pedido, luego los más cercanos al mínimo
      if ((b.orderQty > 0 ? 1 : 0) !== (a.orderQty > 0 ? 1 : 0)) {
        return (b.orderQty > 0 ? 1 : 0) - (a.orderQty > 0 ? 1 : 0);
      }
      return (a.stock - a.min) - (b.stock - b.min);
    });
  }, [mode, filteredProducts, customQtyByMode.MINMAX, showAllForSupplier, listSearch, forecastByProductId]);

  // OPCIÓN 3: MANUAL LOGIC (Búsqueda)
  const searchResults = useMemo(() => {
    if (!manualSearch.trim()) return [];
    const s = manualSearch.toLowerCase();
    return filteredProducts.filter(p => {
      const skuMatch = String(p.sku || '').toLowerCase().includes(s);
      const nameMatch = String(p.name || '').toLowerCase().includes(s);
      const b2Match = p.barcode2 && String(p.barcode2).toLowerCase().includes(s);
      const b3Match = p.barcode3 && String(p.barcode3).toLowerCase().includes(s);
      return nameMatch || skuMatch || b2Match || b3Match;
    }).slice(0, 8);
  }, [manualSearch, filteredProducts]);

  const addToManualCart = (p: Product) => {
    if (!manualCart.find(item => item.id === p.id)) {
      setManualCart([...manualCart, { ...p, orderQty: 1 }]);
    }
    setManualSearch('');
  };

  const updateOrderQty = (id: number, qty: number) => {
    const val = Math.max(0, Math.round(Number(qty) || 0));
    if (mode === 'MANUAL') {
      setManualCart(cart => cart.map(item => item.id === id ? { ...item, orderQty: val } : item));
    } else {
      setCustomQtyByMode(prev => ({
        ...prev,
        [mode]: { ...prev[mode], [id]: val }
      }));
    }
  };

  const resetManualEditsForMode = () => {
    if (mode === 'MANUAL') return;
    setCustomQtyByMode(prev => ({ ...prev, [mode]: {} }));
    showToast('✓ Cantidades restablecidas a las sugerencias calculadas por el sistema.');
  };

  // Surtir en 1 clic los productos en stock 0 que llevan >30 días sin venta usando su Máximo/Mínimo configurado
  const handleRestockZeroSilentWithMinMax = () => {
    const targets = providerForecasts.filter(f => f.isZeroStockNoRecentSales && f.product.id);
    if (targets.length === 0) {
      showToast('⚠️ No hay faltantes en 0 sin movimiento en los últimos 30 días.');
      return;
    }
    const nextEdits: Record<number, number> = { ...customQtyByMode.ESTADISTICAS };
    let applied = 0;
    for (const f of targets) {
      if (!f.product.id) continue;
      // Si ya fue rescatado por historial 12M con cantidad > 0, respetamos el mayor entre rescate y mínimo
      const fallbackQty = Math.max(
        1,
        Number(f.product.max_stock) > 0
          ? Math.min(Number(f.product.max_stock), 6)
          : Math.max(2, Number(f.product.min_stock) || 2)
      );
      const desired = f.calculatedQty > 0 ? f.calculatedQty : fallbackQty;
      if (desired > 0 && nextEdits[f.product.id] === undefined) {
        nextEdits[f.product.id] = desired;
        applied++;
      }
    }
    setCustomQtyByMode(prev => ({ ...prev, ESTADISTICAS: nextEdits }));
    showToast(`✅ Se asignó surtido inicial (Mín/Máx) a ${applied} faltantes en 0 sin movimiento reciente.`, 4000);
  };

  const removeManualItem = (id: number) => {
    setManualCart(cart => cart.filter(item => item.id !== id));
  };

  // Auto-Calibrar Mínimos y Máximos del catálogo con las ventas reales de 4 meses
  const handleAutoCalibrateMinMax = async () => {
    const candidates = providerForecasts.filter(f => f.product.id && f.sold120d > 0);
    if (candidates.length === 0) {
      showToast('⚠️ No hay productos con ventas en los últimos 4 meses para calibrar.');
      return;
    }

    const scopeLabel = providerFilter === 'TODOS LOS PROVEEDORES'
      ? `TODOS los proveedores (${candidates.length} productos con venta)`
      : `${providerFilter} (${candidates.length} productos con venta)`;

    const confirmed = window.confirm(
      `⚡ AUTO-CALIBRAR STOCK MÍNIMO Y MÁXIMO (VENTAS 4 MESES)\n\n` +
      `Alcance: ${scopeLabel}\n` +
      `Parámetros: Cobertura ${daysToCover} días · Entrega ${leadTimeDays} días · Protección ${serviceLevel}%\n\n` +
      `• Stock Mínimo = Punto de Reorden (demanda durante entrega + seguridad)\n` +
      `• Stock Máximo = Meta óptima anti-desabasto para cubrir el ciclo completo\n\n` +
      `¿Deseas actualizar automáticamente los Mínimos y Máximos en tu catálogo?`
    );
    if (!confirmed) return;

    setIsCalibrating(true);
    try {
      let updatedCount = 0;
      await db.transaction('rw', db.products, async () => {
        for (const f of candidates) {
          if (!f.product.id) continue;
          const curMin = f.product.min_stock ?? 0;
          const curMax = f.product.max_stock ?? 0;
          if (curMin !== f.recommendedMin || curMax !== f.recommendedMax) {
            await db.products.update(f.product.id, {
              min_stock: f.recommendedMin,
              max_stock: f.recommendedMax
            });
            updatedCount++;
          }
        }
      });
      notifyDataMutation();
      setCustomQtyByMode(prev => ({ ...prev, MINMAX: {} }));
      showToast(`✅ ¡Mínimos y Máximos calibrados con ventas de 4 meses en ${updatedCount} productos!`, 4500);
    } catch (err) {
      console.error('Error calibrando Min/Max:', err);
      showToast('❌ Error al calibrar Mínimos y Máximos.');
    } finally {
      setIsCalibrating(false);
    }
  };

  // Negados handlers (Opción 3 Manual)
  const handleAddNegadoToManual = (item: any) => {
    const qty = Number(item.requested_qty || item.total_qty_needed || 1);
    const match = products.find(p =>
      (item.sku && String(p.sku).trim() === String(item.sku).trim()) ||
      (p.name && p.name.toLowerCase().trim() === String(item.name || '').toLowerCase().trim())
    );

    if (match) {
      setManualCart(prev => {
        const exists = prev.find(p => p.id === match.id);
        if (exists) {
          return prev.map(p => p.id === match.id ? { ...p, orderQty: (p.orderQty || 1) + qty } : p);
        }
        return [...prev, { ...match, orderQty: qty }];
      });
    } else {
      const tempId = Math.floor(Math.random() * -100000);
      const synth: Product & { orderQty: number } = {
        id: tempId,
        sku: item.sku || 'FALTANTE',
        name: item.name,
        category: 'Faltantes',
        price: 0,
        cost: 0,
        stock: 0,
        status: 'ACTIVO',
        orderQty: qty
      };
      setManualCart(prev => {
        const exists = prev.find(p => p.name === synth.name);
        if (exists) {
          return prev.map(p => p.name === synth.name ? { ...p, orderQty: (p.orderQty || 1) + qty } : p);
        }
        return [...prev, synth];
      });
    }

    showToast(`✓ Se agregó "${item.name}" (${qty} pz) a tu pedido manual`);
  };

  const handleAddAllNegadosToManual = () => {
    if (!negadosList || negadosList.length === 0) return;
    negadosList.forEach(item => handleAddNegadoToManual(item));
    showToast(`✓ Se agregaron ${negadosList.length} productos faltantes solicitados en caja`);
  };

  const handleClearNegados = () => {
    if (!window.confirm('¿Deseas marcar todos los faltantes registrados como atendidos/surtidos?')) return;
    localStorage.removeItem('nexus_productos_negados');
    setNegadosList([]);
    fetch('http://127.0.0.1:3002/api/negados', { method: 'DELETE' }).catch(() => {});
    showToast('✓ Lista de faltantes de caja reiniciada.');
  };

  const handleDeleteSingleNegado = (item: any) => {
    if (!window.confirm(`¿Marcar "${item.name}" como surtido y quitar de la lista de faltantes?`)) return;
    const targetId = item.id;
    const updated = negadosList.filter(n => (n.id && targetId ? n.id !== targetId : n.name !== item.name));
    setNegadosList(updated);
    localStorage.setItem('nexus_productos_negados', JSON.stringify(updated));
    fetch(`http://127.0.0.1:3002/api/negados/${encodeURIComponent(targetId || item.name)}`, { method: 'DELETE' }).catch(() => {});
    showToast(`✓ "${item.name}" marcado como surtido y retirado.`);
  };

  // Lista Activa según el modo seleccionado
  const activeList: any[] = mode === 'ESTADISTICAS'
    ? statSuggestions
    : (mode === 'MINMAX' ? minMaxSuggestions : manualCart);

  // Filtrar solo los productos que tienen cantidad a pedir > 0 para la orden final
  const itemsToOrder = useMemo(() => {
    return activeList.filter(i => (i.orderQty || 0) > 0);
  }, [activeList]);

  const totalCost = itemsToOrder.reduce((sum, item) => sum + ((item.cost || 0) * (item.orderQty || 0)), 0);
  const totalPieces = itemsToOrder.reduce((sum, item) => sum + (item.orderQty || 0), 0);
  const missingCostItemsCount = itemsToOrder.filter(item => !item.cost || Number(item.cost) <= 0).length;
  const activeModeEditCount = mode === 'MANUAL' ? 0 : Object.keys(customQtyByMode[mode]).length;

  const generateOrder = async () => {
    if (itemsToOrder.length === 0) {
      showToast('⚠️ No hay productos con piezas a pedir en el pedido.');
      return;
    }
    const items = itemsToOrder.map(i => ({
      sku: i.sku,
      name: i.name,
      unit_measure: i.unit_measure || 'PZA',
      cost: i.cost || 0,
      price: i.price || 0,
      qty: i.orderQty || 0,
      total: (i.cost || 0) * (i.orderQty || 0)
    }));

    const folioToUse = editingFolio || ('OC-' + Date.now().toString().slice(-6));

    if (editingOrderId) {
      await db.compras.update(editingOrderId, {
        folio: folioToUse,
        date: new Date().toISOString(),
        provider: providerFilter,
        items,
        subtotal: totalCost,
        total: totalCost,
        status: 'ORDEN'
      });
      showToast(`✅ ¡Orden de Compra #${folioToUse} actualizada con éxito (${itemsToOrder.length} partidas · ${totalPieces} pzas)!`, 4000);
    } else {
      await db.compras.add({
        folio: folioToUse,
        date: new Date().toISOString(),
        provider: providerFilter,
        items,
        subtotal: totalCost,
        total: totalCost,
        status: 'ORDEN'
      });
      showToast(`✅ ¡Orden de Compra #${folioToUse} guardada con éxito (${itemsToOrder.length} partidas · ${totalPieces} pzas)!`, 4000);
    }
    notifyDataMutation();

    setManualCart([]);
    setCustomQtyByMode({ ESTADISTICAS: {}, MINMAX: {} });
    setEditingOrderId(null);
    setEditingFolio('');
    localStorage.removeItem('nexus_pos_oc_draft');
  };

  const clearWorkingOrder = () => {
    setManualCart([]);
    setCustomQtyByMode({ ESTADISTICAS: {}, MINMAX: {} });
    setEditingOrderId(null);
    setEditingFolio('');
    localStorage.removeItem('nexus_pos_oc_draft');
  };

  const handleLoadSavedOrder = async (order: any) => {
    if (!order || !order.items) return;
    setEditingOrderId(order.id || null);
    setEditingFolio(order.folio || '');
    setProviderFilter(order.provider || 'TODOS LOS PROVEEDORES');
    setMode('MANUAL');

    const allProds = await db.products.toArray();
    const prodMap = new Map(allProds.map(p => [String(p.sku || '').toLowerCase(), p]));

    const loadedCart: (Product & { orderQty: number })[] = [];

    order.items.forEach((item: any) => {
      const dbP = prodMap.get(String(item.sku || '').toLowerCase());
      if (dbP && dbP.id) {
        loadedCart.push({
          ...dbP,
          cost: item.cost ?? dbP.cost,
          orderQty: item.qty || 1
        });
      } else {
        const tempId = Math.floor(Math.random() * -10000);
        const synthProd: Product & { orderQty: number } = {
          id: tempId,
          sku: item.sku || 'N/A',
          name: item.name || 'PRODUCTO',
          category: 'General',
          price: item.price || 0,
          cost: item.cost || 0,
          stock: 0,
          status: 'ACTIVO',
          orderQty: item.qty || 1
        };
        loadedCart.push(synthProd);
      }
    });

    setManualCart(loadedCart);
    setShowSavedOrdersModal(false);
  };

  const handleTransferToEntradas = async (order: any) => {
    if (!order || !order.items) return;
    const allProds = await db.products.toArray();
    const prodSkuMap = new Map(allProds.map(p => [String(p.sku || '').trim().toLowerCase(), p]));
    const prodNameMap = new Map(allProds.map(p => [String(p.name || '').trim().toLowerCase(), p]));

    const entradaItems = order.items.map((item: any) => {
      const cleanSku = String(item.sku || '').trim().toLowerCase();
      const cleanName = String(item.name || '').trim().toLowerCase();
      const dbP = prodSkuMap.get(cleanSku) || prodNameMap.get(cleanName);
      return {
        ...(dbP || {}),
        id: dbP?.id || item.id,
        sku: item.sku || dbP?.sku || '',
        name: item.name || dbP?.name || '',
        cost: item.cost || dbP?.cost || 0,
        price: item.price || dbP?.price || 0,
        entradaQty: item.qty || 1,
        ieps: dbP?.ieps !== undefined ? Number(dbP.ieps) : (Number(item.ieps) || 0),
        iva: dbP?.iva !== undefined ? Number(dbP.iva) : (Number(item.iva) || 0),
      };
    });

    localStorage.setItem('nexus_load_po_to_entrada', JSON.stringify({
      orderId: order.id,
      provider: order.provider,
      folio: order.folio,
      items: entradaItems
    }));

    alert(`¡Orden #${order.folio} lista para cargarse!\n\nHaz clic en "Entradas" en el menú de la izquierda para procesar la llegada.`);
    setShowSavedOrdersModal(false);
  };

  const handleDeleteSavedOrder = async (id: number) => {
    if (window.confirm('¿Seguro que deseas eliminar esta Orden de Compra guardada?')) {
      await db.compras.delete(id);
      notifyDataMutation();
    }
  };

  const handleMarkAsReceived = async (id: number) => {
    await db.compras.update(id, {
      status: 'RECIBIDA',
      fechaRecepcion: new Date().toISOString()
    });
    notifyDataMutation();
  };

  const filteredSavedOrders = useMemo(() => {
    const list = ordersTab === 'PENDIENTES' ? pendingOrders : receivedOrders;
    const q = savedOrdersSearch.trim().toLowerCase();
    const sorted = [...list].reverse();
    if (!q) return sorted;
    return sorted.filter(o =>
      String(o.folio || '').toLowerCase().includes(q) ||
      String(o.provider || '').toLowerCase().includes(q)
    );
  }, [ordersTab, pendingOrders, receivedOrders, savedOrdersSearch]);

  const handleExportExcel = () => {
    if (itemsToOrder.length === 0) return alert('No hay artículos con cantidad mayor a cero para exportar.');
    try {
      const settings = useSettings.getState();
      const companyName = settings.nombreNegocio || 'MISCELANEA BRITTANY';
      const address = settings.direccion || 'TUXTLA GUTIERREZ, CHIAPAS';

      const includeForecastCols = mode === 'ESTADISTICAS';
      const wsData: any[][] = [
        ['ORDEN DE COMPRA INTELIGENTE / PROYECCIÓN ANTI-DESABASTO'],
        ['Empresa:', companyName],
        ['Dirección:', address],
        ['Proveedor:', providerFilter],
        ['Análisis:', includeForecastCols ? `${daysToAnalyze} días históricos · Cobertura ${daysToCover}d + Entrega ${leadTimeDays}d · Protección ${serviceLevel}% · Escenario +${demandBoostPct}%` : mode],
        ['Fecha de Generación:', new Date().toLocaleString('es-MX')],
        [''],
        includeForecastCols
          ? ['CÓDIGO (SKU)', 'DESCRIPCIÓN DEL PRODUCTO', 'ABC', 'RIESGO', 'VENTAS 4M', 'PROY/DÍA', 'STOCK ACTUAL', 'DÍAS STOCK', 'SEGURIDAD', 'CANTIDAD A PEDIR', 'COSTO UNITARIO', 'TOTAL LÍNEA']
          : ['CÓDIGO (SKU)', 'DESCRIPCIÓN DEL PRODUCTO', 'STOCK ACTUAL', 'CANTIDAD A PEDIR', 'COSTO UNITARIO', 'TOTAL LÍNEA']
      ];

      itemsToOrder.forEach(item => {
        const itemTotal = (item.cost || 0) * (item.orderQty || 0);
        if (includeForecastCols && item.forecast) {
          const f: ProductForecast = item.forecast;
          wsData.push([
            item.sku,
            item.name,
            f.abcClass,
            f.risk,
            f.sold120d,
            Number(f.projectedDaily.toFixed(2)),
            item.stock,
            isFinite(f.daysOfStock) ? Number(f.daysOfStock.toFixed(1)) : 'N/A',
            Math.ceil(f.safetyStock),
            item.orderQty,
            item.cost || 0,
            itemTotal
          ]);
        } else {
          wsData.push([
            item.sku,
            item.name,
            item.stock,
            item.orderQty,
            item.cost || 0,
            itemTotal
          ]);
        }
      });

      if (includeForecastCols) {
        wsData.push(['TOTAL PEDIDO:', '', '', '', '', '', '', '', '', totalPieces, '', totalCost]);
      } else {
        wsData.push(['TOTAL PEDIDO:', '', '', totalPieces, '', totalCost]);
      }

      const ws = XLSX.utils.aoa_to_sheet(wsData);
      ws['!cols'] = includeForecastCols
        ? [
            { wch: 16 }, { wch: 42 }, { wch: 6 }, { wch: 11 }, { wch: 11 }, { wch: 10 },
            { wch: 13 }, { wch: 11 }, { wch: 11 }, { wch: 16 }, { wch: 14 }, { wch: 16 }
          ]
        : [
            { wch: 18 }, { wch: 45 }, { wch: 15 }, { wch: 18 }, { wch: 16 }, { wch: 18 }
          ];

      const wb = XLSX.utils.book_new();
      XLSX.utils.book_append_sheet(wb, ws, 'Orden_Compra');
      XLSX.writeFile(wb, `Orden_Compra_${providerFilter.replace(/[^a-zA-Z0-9]+/g, '_')}_${new Date().toISOString().split('T')[0]}.xlsx`);
    } catch (e) {
      console.error(e);
      alert('Error al generar Excel del pedido');
    }
  };

  const sendWhatsapp = () => {
    if (itemsToOrder.length === 0) return alert('No hay artículos con piezas a pedir en el pedido.');
    const matchedProv = providers.find(
      p => p.name && p.name.trim().toUpperCase() === providerFilter.trim().toUpperCase()
    );
    const defaultPhone = matchedProv?.phone ? matchedProv.phone.replace(/\D/g, '') : '';
    let phone = window.prompt('Número de WhatsApp del proveedor (10 dígitos):', defaultPhone) || '';
    phone = phone.replace(/\D/g, '');
    if (phone.length < 10) return alert('Número de WhatsApp inválido');

    const lines = itemsToOrder.map(i => `• *${i.orderQty} pz* - ${i.name.toUpperCase()} (SKU: ${i.sku || 'N/A'}) @ $${(i.cost || 0).toFixed(2)} = *$${((i.cost || 0) * i.orderQty).toFixed(2)}*`).join('\n');
    const msg = `🧾 *ORDEN DE COMPRA* 🧾\n` +
      `🏢 *${(useSettings.getState().nombreNegocio || 'MISCELANEA BRITTANY').toUpperCase()}*\n` +
      `📦 *PROVEEDOR:* ${providerFilter}\n` +
      `📅 *FECHA:* ${new Date().toLocaleDateString('es-MX')}\n` +
      `----------------------------------------\n` +
      `🛒 *PRODUCTOS SOLICITADOS:*\n${lines}\n` +
      `----------------------------------------\n` +
      `📦 *TOTAL PIEZAS:* ${totalPieces}\n` +
      `💵 *INVERSIÓN ESTIMADA: $${totalCost.toFixed(2)} MXN*\n` +
      `----------------------------------------\n` +
      `✨ Favor de confirmar recepción de pedido.`;

    const waUrl = `https://wa.me/52${phone.slice(-10)}?text=${encodeURIComponent(msg)}`;

    try {
      if ((window as any).require) {
        const { shell } = (window as any).require('electron');
        if (shell && shell.openExternal) {
          shell.openExternal(waUrl);
        } else {
          window.open(waUrl, '_blank');
        }
      } else {
        window.open(waUrl, '_blank');
      }
    } catch {
      window.open(waUrl, '_blank');
    }

    setTimeout(() => {
      handleExportPDF();
    }, 300);
  };

  const handlePrintTicket = () => {
    if (itemsToOrder.length === 0) return alert('No hay artículos con piezas a pedir en la orden.');
    const settings = useSettings.getState();
    const companyName = settings.nombreNegocio || 'MISCELANEA BRITTANY';
    const dateStr = new Date().toLocaleString('es-MX');

    const w = window.open('', '_blank', 'width=450,height=700');
    if (!w) return alert('Permite ventanas emergentes para imprimir el ticket de compra.');

    const itemRows = itemsToOrder.map(i => `
      <tr>
        <td class="c-qty">${i.orderQty}</td>
        <td class="c-desc">${i.name}</td>
        <td class="c-tot">$${((i.cost || 0) * i.orderQty).toFixed(2)}</td>
      </tr>
    `).join('');

    w.document.write(`
      <html>
        <head>
          <title>Ticket Orden de Compra</title>
          <style>
            @page { size: 58mm auto; margin: 0; }
            * { color: #000000 !important; font-weight: 700 !important; }
            body {
              font-family: Arial, Helvetica, sans-serif;
              font-size: 8px;
              width: 54mm;
              margin: 0 auto;
              padding: 2mm 1mm;
              background-color: #ffffff !important;
              -webkit-print-color-adjust: exact;
              print-color-adjust: exact;
            }
            h2, h3, p { margin: 1px 0; text-align: center; text-transform: uppercase; }
            h2 { font-size: 10px; }
            h3 { font-size: 9px; }
            table { width: 100%; border-collapse: collapse; margin-top: 2px; font-size: 7.5px; table-layout: fixed; }
            th { border-bottom: 1px solid #000000 !important; text-align: left; padding: 1px 0; font-size: 7.5px; }
            td { padding: 1px 0; vertical-align: top; font-size: 7.5px; line-height: 1.15; }
            .c-qty { width: 14%; text-align: center; }
            .c-desc { width: 58%; text-transform: uppercase; word-break: break-word; padding: 1px 2px; }
            .c-tot { width: 28%; text-align: right; }
            .divider { border-top: 1px dashed #000000 !important; margin: 3px 0; }
            .grand { display: flex; justify-content: space-between; font-size: 11px; font-weight: 900 !important; margin-top: 2px; }
          </style>
        </head>
        <body>
          <h2>${companyName}</h2>
          <h3>ORDEN DE COMPRA</h3>
          <p>PROV: ${providerFilter} | ${dateStr}</p>
          <div class="divider"></div>
          <table>
            <thead>
              <tr>
                <th class="c-qty">CANT</th>
                <th class="c-desc">DESCRIPCIÓN</th>
                <th class="c-tot">TOTAL</th>
              </tr>
            </thead>
            <tbody>
              ${itemRows}
            </tbody>
          </table>
          <div class="divider"></div>
          <div class="grand"><span>TOTAL GENERAL:</span><span>$${totalCost.toFixed(2)}</span></div>
          <script>
            window.onload = function() { window.print(); setTimeout(function() { window.close(); }, 500); };
          </script>
        </body>
      </html>
    `);
    w.document.close();
  };

  const handleExportPDF = () => {
    if (itemsToOrder.length === 0) return alert('No hay artículos con piezas a pedir en la orden.');
    const settings = useSettings.getState();
    const companyName = settings.nombreNegocio || 'MISCELANEA BRITTANY';
    const address = settings.direccion || 'TUXTLA GUTIERREZ, CHIAPAS';
    const phone = settings.telefono || '';
    const dateStr = new Date().toLocaleString('es-MX');
    const folio = editingFolio || ('OC-' + Date.now().toString().slice(-6));

    const w = window.open('', '_blank', 'width=800,height=900');
    if (!w) return alert('Permite ventanas emergentes para abrir la orden en PDF.');

    const rowsHtml = itemsToOrder.map((i, idx) => `
      <tr style="background-color: ${idx % 2 === 0 ? '#f8fafc' : '#ffffff'};">
        <td style="padding: 8px; font-family: monospace;">${i.sku || 'N/A'}</td>
        <td style="padding: 8px; font-weight: bold; text-transform: uppercase;">${i.name}</td>
        <td style="padding: 8px; text-align: center; font-weight: bold;">${i.orderQty}</td>
        <td style="padding: 8px; text-align: right;">$${(i.cost || 0).toFixed(2)}</td>
        <td style="padding: 8px; text-align: right; font-weight: bold; color: #059669;">$${((i.cost || 0) * i.orderQty).toFixed(2)}</td>
      </tr>
    `).join('');

    w.document.write(`
      <html>
        <head>
          <title>Orden_Compra_${folio}</title>
          <style>
            @page { size: letter; margin: 15mm; }
            body { font-family: 'Helvetica Neue', Arial, sans-serif; color: #1e293b; margin: 0; padding: 20px; }
            .header { display: flex; justify-content: space-between; align-items: center; border-bottom: 3px solid #2563eb; padding-bottom: 15px; margin-bottom: 20px; }
            .company-name { font-size: 20px; font-weight: 900; color: #0f172a; text-transform: uppercase; }
            .company-sub { font-size: 11px; color: #64748b; margin-top: 4px; }
            .order-title { text-align: right; }
            .order-title h1 { margin: 0; font-size: 22px; color: #2563eb; font-weight: 900; }
            .order-title p { margin: 4px 0 0 0; font-size: 12px; font-family: monospace; font-weight: bold; color: #475569; }
            .info-grid { display: grid; grid-template-columns: 1fr 1fr; gap: 15px; background: #f1f5f9; padding: 12px 16px; border-radius: 8px; margin-bottom: 20px; font-size: 12px; }
            .info-grid strong { color: #334155; }
            table { width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 12px; }
            th { background-color: #1e293b; color: #ffffff; text-align: left; padding: 10px 8px; font-size: 11px; text-transform: uppercase; letter-spacing: 0.5px; }
            td { border-bottom: 1px solid #e2e8f0; }
            .summary-card { background: #ecfdf5; border: 1px solid #10b981; padding: 16px; border-radius: 8px; text-align: right; width: 300px; margin-left: auto; }
            .summary-card p { margin: 4px 0; font-size: 12px; }
            .summary-card .total { font-size: 20px; font-weight: 900; color: #047857; margin-top: 8px; border-top: 1px solid #a7f3d0; padding-top: 6px; }
          </style>
        </head>
        <body>
          <div class="header">
            <div>
              <div class="company-name">${companyName}</div>
              <div class="company-sub">${address} ${phone ? ' | Tel: ' + phone : ''}</div>
            </div>
            <div class="order-title">
              <h1>ORDEN DE COMPRA</h1>
              <p>FOLIO: #${folio}</p>
            </div>
          </div>

          <div class="info-grid">
            <div>
              <p><strong>PROVEEDOR:</strong> ${providerFilter}</p>
              <p><strong>FECHA EMISIÓN:</strong> ${dateStr}</p>
              ${mode === 'ESTADISTICAS' ? `<p><strong>PROYECCIÓN:</strong> ${daysToAnalyze}d histórico · Cobertura ${daysToCover}d (+${leadTimeDays}d entrega) · Nivel ${serviceLevel}%</p>` : ''}
            </div>
            <div style="text-align: right;">
              <p><strong>TOTAL PARTIDAS:</strong> ${itemsToOrder.length}</p>
              <p><strong>TOTAL PIEZAS:</strong> ${totalPieces} pzas</p>
            </div>
          </div>

          <table>
            <thead>
              <tr>
                <th style="width: 20%;">SKU</th>
                <th style="width: 45%;">DESCRIPCIÓN PRODUCTO</th>
                <th style="width: 10%; text-align: center;">CANT.</th>
                <th style="width: 12%; text-align: right;">COSTO U.</th>
                <th style="width: 13%; text-align: right;">TOTAL LÍNEA</th>
              </tr>
            </thead>
            <tbody>
              ${rowsHtml}
            </tbody>
          </table>

          <div class="summary-card">
            <p>Subtotal: <strong>$${totalCost.toFixed(2)}</strong></p>
            <p>Total Piezas: <strong>${totalPieces} pzs</strong></p>
            <div class="total">TOTAL DE COMPRA: $${totalCost.toFixed(2)} MXN</div>
          </div>

          <script>
            window.onload = function() { window.print(); };
          </script>
        </body>
      </html>
    `);
    w.document.close();
  };

  // Helpers visuales para riesgo, ABC y tendencia
  const getRiskStyle = (risk: ProductForecast['risk']) => {
    switch (risk) {
      case 'AGOTADO':
        return { bg: 'bg-rose-500/20 border-rose-500/50 text-rose-300', iconBg: 'bg-rose-950/60 text-rose-400 border-rose-500/30', label: 'AGOTADO' };
      case 'CRITICO':
        return { bg: 'bg-orange-500/20 border-orange-500/50 text-orange-300', iconBg: 'bg-orange-950/60 text-orange-400 border-orange-500/30', label: 'CRÍTICO' };
      case 'REPONER':
        return { bg: 'bg-blue-500/20 border-blue-500/40 text-blue-300', iconBg: 'bg-blue-900/30 text-blue-400 border-blue-500/20', label: 'REPONER' };
      case 'OPTIMO':
        return { bg: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300', iconBg: 'bg-emerald-950/50 text-emerald-400 border-emerald-500/20', label: 'ÓPTIMO' };
      default:
        return { bg: 'bg-slate-700/40 border-slate-600/40 text-slate-400', iconBg: 'bg-slate-900 text-slate-500 border-slate-700/40', label: 'SIN VENTAS' };
    }
  };

  const getAbcBadge = (abc: ProductForecast['abcClass']) => {
    if (abc === 'A') return 'bg-amber-500/20 border-amber-400/50 text-amber-300';
    if (abc === 'B') return 'bg-sky-500/20 border-sky-400/40 text-sky-300';
    return 'bg-slate-800 border-slate-700 text-slate-400';
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-[#0b1120] text-slate-200 overflow-hidden">

      {/* HEADER */}
      <div className="h-20 flex items-center justify-between px-6 bg-nexus-900/50 backdrop-blur-md border-b border-nexus-800 shrink-0">
        <div className="flex items-center gap-3">
          <BrainCircuit className="w-8 h-8 text-blue-500 shrink-0" />
          <div>
            <h2 className="font-black text-xl tracking-wider text-white">
              ÓRDENES DE COMPRA <span className="text-blue-400">(IA 4 MESES)</span>
            </h2>
            <p className="text-slate-400 text-xs uppercase font-bold">
              PROYECCIÓN ANTI-DESABASTO · {salesIndex.analyzedTicketsCount.toLocaleString('es-MX')} TICKETS ANALIZADOS
              {salesIndex.recoveredByAltOrName > 0 && (
                <span className="text-emerald-400 ml-2">
                  (+{salesIndex.recoveredByAltOrName.toLocaleString('es-MX')} VENTAS RECUPERADAS POR CÓDIGO ALTERNO)
                </span>
              )}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowSupplierOverviewModal(true)}
            className="bg-indigo-950/70 hover:bg-indigo-900 text-indigo-200 border border-indigo-500/40 px-3 py-2 rounded-xl font-black text-xs uppercase flex items-center gap-1.5 transition-colors"
            title="Ver semáforo anti-desabasto de todos los proveedores"
          >
            <Building2 className="w-4 h-4 text-indigo-400" /> PROVEEDORES
            {urgentSuppliersCount > 0 && (
              <span className="bg-rose-600 text-white text-[10px] font-black px-1.5 py-0.5 rounded-full">
                {urgentSuppliersCount}
              </span>
            )}
          </button>
          <button
            onClick={() => setShowSavedOrdersModal(true)}
            className="bg-nexus-800 hover:bg-nexus-700 text-slate-200 border border-nexus-700 px-3 py-2 rounded-xl font-black text-xs uppercase flex items-center gap-1.5 transition-colors relative"
            title="Ver órdenes de compra guardadas"
          >
            <FileText className="w-4 h-4 text-blue-400" /> GUARDADAS
            {pendingOrders.length > 0 && (
              <span className="bg-blue-600 text-white text-[10px] font-black px-1.5 py-0.5 rounded-full">
                {pendingOrders.length}
              </span>
            )}
          </button>
          <button onClick={handlePrintTicket} className="bg-amber-600 hover:bg-amber-500 text-white px-3 py-2 rounded-xl font-black text-xs uppercase flex items-center gap-1.5 shadow-lg shadow-amber-600/20 transition-colors">
            <Printer className="w-4 h-4" /> TICKET
          </button>
          <button onClick={handleExportPDF} className="bg-purple-600 hover:bg-purple-500 text-white px-3 py-2 rounded-xl font-black text-xs uppercase flex items-center gap-1.5 shadow-lg shadow-purple-600/20 transition-colors">
            <FileText className="w-4 h-4" /> PDF
          </button>
          <button onClick={handleExportExcel} className="bg-[#25D366] hover:bg-[#20b858] text-white px-3 py-2 rounded-xl font-black text-xs uppercase flex items-center gap-1.5 shadow-lg shadow-[#25D366]/20 transition-colors">
            <FileSpreadsheet className="w-4 h-4" /> EXCEL
          </button>
          <button onClick={sendWhatsapp} className="bg-[#25D366]/20 text-[#25D366] border border-[#25D366]/30 px-3 py-2 rounded-xl font-black text-xs uppercase flex items-center gap-1.5 hover:bg-[#25D366]/30 transition-colors">
            <MessageCircle className="w-4 h-4" /> WHATSAPP
          </button>
          <button onClick={generateOrder} className="bg-blue-600 hover:bg-blue-500 text-white px-4 py-2 rounded-xl font-black text-xs uppercase flex items-center gap-1.5 shadow-lg shadow-blue-600/20 transition-colors">
            <ShoppingCart className="w-4 h-4" /> {editingOrderId ? 'ACTUALIZAR ORDEN' : 'GUARDAR COMPRA'}
          </button>
        </div>
      </div>

      <div className="flex-1 flex flex-col overflow-hidden p-5 gap-4">

        {/* NOTIFICACIÓN TOAST VISUAL */}
        {toastMsg && (
          <div className="bg-emerald-950 border border-emerald-500/60 p-3.5 rounded-2xl flex items-center justify-between text-emerald-200 text-sm font-black shrink-0 shadow-2xl">
            <span>{toastMsg}</span>
            <button onClick={() => setToastMsg(null)} className="text-emerald-400 hover:text-white p-1">
              <X className="w-5 h-5" />
            </button>
          </div>
        )}

        {/* BANNER DE EDICIÓN DE ORDEN */}
        {editingOrderId && (
          <div className="bg-amber-950/80 border border-amber-500/50 p-3 rounded-2xl flex justify-between items-center text-amber-200 text-xs font-bold shrink-0 shadow-lg">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-400 shrink-0" />
              <span>EDITANDO ORDEN DE COMPRA: <strong className="text-white font-mono text-sm">#{editingFolio}</strong>. Puedes modificar cantidades, agregar más productos y guardar los cambios.</span>
            </div>
            <button
              onClick={clearWorkingOrder}
              className="bg-amber-900/80 hover:bg-amber-800 border border-amber-500 text-amber-100 px-3 py-1.5 rounded-xl text-xs font-black uppercase transition-colors shrink-0"
            >
              Cancelar Edición
            </button>
          </div>
        )}

        {/* BARRA DE SELECCIÓN DE MODO Y PROVEEDOR */}
        <div className="flex flex-wrap justify-between items-center gap-3 bg-nexus-900/40 border border-nexus-800 p-3.5 rounded-2xl shrink-0">
          <div className="flex gap-2.5 flex-wrap">
            <button
              onClick={() => setMode('ESTADISTICAS')}
              className={`px-4 py-2.5 rounded-xl font-black text-xs uppercase flex items-center gap-2 transition-colors ${mode === 'ESTADISTICAS' ? 'bg-blue-600 text-white shadow-lg shadow-blue-600/20' : 'bg-nexus-900/80 text-slate-400 hover:bg-nexus-800'}`}
            >
              <TrendingUp className="w-4 h-4" /> OPCIÓN 1: PROYECCIÓN IA (4 MESES)
            </button>
            <button
              onClick={() => setMode('MINMAX')}
              className={`px-4 py-2.5 rounded-xl font-black text-xs uppercase flex items-center gap-2 transition-colors ${mode === 'MINMAX' ? 'bg-amber-600 text-white shadow-lg shadow-amber-600/20' : 'bg-nexus-900/80 text-slate-400 hover:bg-nexus-800'}`}
            >
              <AlertTriangle className="w-4 h-4" /> OPCIÓN 2: STOCK MÍN / MÁX
              {providerKpis.outdatedMinMax > 0 && (
                <span className="bg-black/30 text-amber-200 px-1.5 py-0.5 rounded text-[10px]">
                  {providerKpis.outdatedMinMax} desfasados
                </span>
              )}
            </button>
            <button
              onClick={() => setMode('MANUAL')}
              className={`px-4 py-2.5 rounded-xl font-black text-xs uppercase flex items-center gap-2 transition-colors ${mode === 'MANUAL' ? 'bg-emerald-600 text-white shadow-lg shadow-emerald-600/20' : 'bg-nexus-900/80 text-slate-400 hover:bg-nexus-800'}`}
            >
              <Package className="w-4 h-4" /> OPCIÓN 3: PEDIDO MANUAL
            </button>
          </div>

          <div className="flex items-center gap-2.5">
            <label className="text-xs font-black text-slate-400 uppercase tracking-widest flex items-center gap-1">
              <Filter className="w-3.5 h-3.5 text-blue-400" /> PROVEEDOR:
            </label>
            <select
              value={providerFilter}
              onChange={e => handleSelectProvider(e.target.value)}
              className="bg-nexus-900 border border-nexus-700 text-white px-3.5 py-2 rounded-xl font-bold text-xs outline-none focus:border-blue-500 max-w-[320px] min-w-[240px]"
            >
              {uniqueProviders.map(p => (
                <option key={p} value={p}>{p}</option>
              ))}
            </select>
            {currentSupplierCadence?.avgGapDays && (
              <button
                onClick={() => {
                  const recCov = Math.max(3, currentSupplierCadence.avgGapDays!);
                  setDaysToCover(recCov);
                  persistCurrentSupplierPref(recCov, leadTimeDays, serviceLevel);
                  showToast(`✓ Cobertura ajustada al ciclo detectado de ${providerFilter}: ${recCov} días`);
                }}
                className="bg-cyan-950/70 hover:bg-cyan-900/80 border border-cyan-500/40 text-cyan-300 px-2.5 py-2 rounded-xl text-[11px] font-black flex items-center gap-1 transition-colors"
                title={`Historial de compras (${currentSupplierCadence.purchaseCount} visitas): este proveedor surte cada ~${currentSupplierCadence.avgGapDays} días. Haz clic para aplicar esta cobertura.`}
              >
                <Clock className="w-3.5 h-3.5" /> Ciclo ~{currentSupplierCadence.avgGapDays}d
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 flex gap-5 overflow-hidden">
          {/* MAIN CONTENT AREA */}
          <div className="flex-[2] flex flex-col bg-nexus-900/30 border border-nexus-800 rounded-2xl overflow-hidden">

            {/* ESTADISTICAS (4 MESES) SETTINGS & KPI BAR */}
            {mode === 'ESTADISTICAS' && (
              <div className="p-3.5 border-b border-nexus-800 bg-nexus-900/50 space-y-3 shrink-0">
                <div className="flex flex-wrap gap-4 items-end justify-between">
                  {/* Ventana histórica */}
                  <div>
                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">
                      Histórico Analizado (4 Meses Rec.)
                    </label>
                    <div className="flex items-center gap-1">
                      {[
                        { d: 30, lbl: '30D' },
                        { d: 60, lbl: '2M' },
                        { d: 90, lbl: '3M' },
                        { d: 120, lbl: '4M ★' }
                      ].map(opt => (
                        <button
                          key={opt.d}
                          onClick={() => setDaysToAnalyze(opt.d)}
                          className={`px-2.5 py-1.5 rounded-lg text-xs font-black transition-colors ${daysToAnalyze === opt.d ? 'bg-blue-600 text-white shadow' : 'bg-nexus-800 text-slate-400 hover:bg-nexus-700'}`}
                        >
                          {opt.lbl}
                        </button>
                      ))}
                      <input
                        type="number"
                        min="7"
                        max="180"
                        value={daysToAnalyze}
                        onChange={e => setDaysToAnalyze(Math.max(1, Math.min(180, Number(e.target.value) || 120)))}
                        className="w-14 bg-nexus-800 border border-nexus-700 rounded-lg px-2 py-1 text-white text-center font-black outline-none focus:border-blue-500 text-xs"
                        title="Días históricos (1-180)"
                      />
                    </div>
                  </div>

                  {/* Cobertura deseada */}
                  <div>
                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">
                      Días Cobertura
                    </label>
                    <div className="flex items-center gap-1">
                      {[7, 15, 30].map(c => (
                        <button
                          key={c}
                          onClick={() => {
                            setDaysToCover(c);
                            persistCurrentSupplierPref(c, leadTimeDays, serviceLevel);
                          }}
                          className={`px-2 py-1.5 rounded-lg text-xs font-black transition-colors ${daysToCover === c ? 'bg-emerald-600 text-white' : 'bg-nexus-800 text-slate-400 hover:bg-nexus-700'}`}
                        >
                          {c}d
                        </button>
                      ))}
                      <input
                        type="number"
                        min="1"
                        max="90"
                        value={daysToCover}
                        onChange={e => {
                          const val = Math.max(1, Math.min(90, Number(e.target.value) || 1));
                          setDaysToCover(val);
                          persistCurrentSupplierPref(val, leadTimeDays, serviceLevel);
                        }}
                        className="w-14 bg-nexus-800 border border-nexus-700 rounded-lg px-2 py-1 text-white text-center font-black outline-none focus:border-emerald-500 text-xs"
                      />
                    </div>
                  </div>

                  {/* Lead Time / Entrega */}
                  <div>
                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1">
                      Entrega (Días)
                    </label>
                    <input
                      type="number"
                      min="0"
                      max="15"
                      value={leadTimeDays}
                      onChange={e => {
                        const val = Math.max(0, Math.min(15, Number(e.target.value) || 0));
                        setLeadTimeDays(val);
                        persistCurrentSupplierPref(daysToCover, val, serviceLevel);
                      }}
                      className="w-16 bg-nexus-800 border border-nexus-700 rounded-lg px-2 py-1.5 text-white text-center font-black outline-none focus:border-blue-500 text-xs"
                      title="Días que tarda el proveedor en entregar desde que haces el pedido"
                    />
                  </div>

                  {/* Protección Anti-Desabasto */}
                  <div>
                    <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1 flex items-center gap-1">
                      <ShieldCheck className="w-3 h-3 text-emerald-400" /> Anti-Desabasto
                    </label>
                    <div className="flex items-center gap-1">
                      {(['90', '95', '98'] as ServiceLevel[]).map(sl => (
                        <button
                          key={sl}
                          onClick={() => {
                            setServiceLevel(sl);
                            persistCurrentSupplierPref(daysToCover, leadTimeDays, sl, demandBoostPct);
                          }}
                          className={`px-2 py-1.5 rounded-lg text-xs font-black transition-colors ${serviceLevel === sl ? 'bg-indigo-600 text-white shadow' : 'bg-nexus-800 text-slate-400 hover:bg-nexus-700'}`}
                          title={sl === '90' ? 'Conservador (menor inversión)' : sl === '95' ? 'Recomendado (98% fill rate)' : 'Máxima protección contra desabasto'}
                        >
                          {sl}%
                        </button>
                      ))}
                    </div>
                  </div>

                  {/* Proyección por si se vende más */}
                  <div>
                    <label className="block text-[10px] font-black text-emerald-400 uppercase tracking-widest mb-1 flex items-center gap-1">
                      <TrendingUp className="w-3 h-3" /> Si se vende más
                    </label>
                    <div className="flex items-center gap-1">
                      {[0, 10, 20, 35].map(pct => (
                        <button
                          key={pct}
                          onClick={() => {
                            setDemandBoostPct(pct);
                            persistCurrentSupplierPref(daysToCover, leadTimeDays, serviceLevel, pct);
                          }}
                          className={`px-2 py-1.5 rounded-lg text-xs font-black transition-colors ${demandBoostPct === pct ? 'bg-emerald-600 text-white shadow' : 'bg-nexus-800 text-slate-400 hover:bg-nexus-700'}`}
                          title={pct === 0 ? 'Proyección normal basada en 4 meses' : `Proyecta +${pct}% extra de venta (quincena, fin de semana o temporada alta)`}
                        >
                          {pct === 0 ? 'Normal' : `+${pct}%`}
                        </button>
                      ))}
                      <input
                        type="number"
                        min="0"
                        max="100"
                        value={demandBoostPct}
                        onChange={e => {
                          const val = Math.max(0, Math.min(100, Number(e.target.value) || 0));
                          setDemandBoostPct(val);
                          persistCurrentSupplierPref(daysToCover, leadTimeDays, serviceLevel, val);
                        }}
                        className="w-12 bg-nexus-800 border border-emerald-500/40 rounded-lg px-1.5 py-1 text-emerald-300 text-center font-black outline-none focus:border-emerald-400 text-xs"
                        title="Porcentaje extra personalizado (0-100%)"
                      />
                      <span className="text-[10px] font-black text-emerald-400">%</span>
                    </div>
                  </div>
                </div>

                {/* FILA 2: FILTROS RÁPIDOS, BUSCADOR Y TOGGLES */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-nexus-800/70">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button
                      onClick={() => { setQuickFilter('TO_ORDER'); setShowAllForSupplier(false); }}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-colors ${quickFilter === 'TO_ORDER' && !showAllForSupplier ? 'bg-blue-600/30 border border-blue-500/60 text-blue-200' : 'bg-nexus-800/70 text-slate-400 hover:text-white'}`}
                    >
                      A Pedir ({providerForecasts.filter(f => f.calculatedQty > 0).length})
                    </button>
                    <button
                      onClick={() => setQuickFilter('URGENT')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-colors flex items-center gap-1 ${quickFilter === 'URGENT' ? 'bg-rose-600/30 border border-rose-500/60 text-rose-200' : 'bg-nexus-800/70 text-slate-400 hover:text-white'}`}
                    >
                      <Flame className="w-3 h-3 text-rose-400" /> Urgentes ({providerKpis.agotados + providerKpis.criticos})
                    </button>
                    <button
                      onClick={() => setQuickFilter('ZERO_SILENT')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-colors flex items-center gap-1 ${quickFilter === 'ZERO_SILENT' ? 'bg-amber-600/30 border border-amber-500/60 text-amber-200' : 'bg-nexus-800/70 text-slate-400 hover:text-white'}`}
                      title="Productos con stock en 0 que llevan más de 30 días sin venta (faltantes prolongados)"
                    >
                      <AlertTriangle className="w-3 h-3 text-amber-400" /> Faltantes en 0 ({providerKpis.zeroSilent})
                    </button>
                    <button
                      onClick={() => setQuickFilter('CLASS_A')}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-colors ${quickFilter === 'CLASS_A' ? 'bg-amber-600/30 border border-amber-500/60 text-amber-200' : 'bg-nexus-800/70 text-slate-400 hover:text-white'}`}
                    >
                      Clase A ({providerForecasts.filter(f => f.abcClass === 'A').length})
                    </button>
                    <button
                      onClick={() => { setQuickFilter('ALL'); setShowAllForSupplier(true); }}
                      className={`px-2.5 py-1 rounded-lg text-[11px] font-black transition-colors ${quickFilter === 'ALL' && showAllForSupplier ? 'bg-slate-600/40 border border-slate-500/60 text-white' : 'bg-nexus-800/70 text-slate-400 hover:text-white'}`}
                    >
                      Catálogo ({providerForecasts.length})
                    </button>

                    <div className="relative ml-1">
                      <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        type="text"
                        value={listSearch}
                        onChange={e => setListSearch(e.target.value)}
                        placeholder="Filtrar producto o SKU..."
                        className="bg-nexus-950 border border-nexus-700 rounded-lg pl-8 pr-3 py-1 text-xs text-white font-bold outline-none focus:border-blue-500 w-44"
                      />
                    </div>
                  </div>

                  <div className="flex items-center gap-3 text-[11px] font-bold text-slate-300 flex-wrap">
                    <label className="flex items-center gap-1.5 cursor-pointer text-amber-300" title="Rescata productos con stock en 0 que dejaron de registrar venta >30 días usando su velocidad real cuando sí tenían inventario">
                      <input
                        type="checkbox"
                        checked={rescueZeroStockOutages}
                        onChange={e => setRescueZeroStockOutages(e.target.checked)}
                        className="w-3.5 h-3.5 rounded"
                      />
                      Rescatar faltantes &gt;30d
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer" title="Resta cantidades que ya están en órdenes pendientes de recibir">
                      <input
                        type="checkbox"
                        checked={deductInTransit}
                        onChange={e => setDeductInTransit(e.target.checked)}
                        className="w-3.5 h-3.5 rounded"
                      />
                      Restar en tránsito
                    </label>
                    <label className="flex items-center gap-1.5 cursor-pointer" title="Incluye productos agotados solicitados en caja con F4">
                      <input
                        type="checkbox"
                        checked={includeNegados}
                        onChange={e => setIncludeNegados(e.target.checked)}
                        className="w-3.5 h-3.5 rounded"
                      />
                      Faltantes F4 ({negadosList.length})
                    </label>
                    {activeModeEditCount > 0 && (
                      <button
                        onClick={resetManualEditsForMode}
                        className="text-amber-300 hover:text-amber-200 bg-amber-950/60 border border-amber-500/40 px-2 py-1 rounded-lg flex items-center gap-1 text-[10px] font-black uppercase"
                      >
                        <RotateCcw className="w-3 h-3" /> Restablecer IA ({activeModeEditCount})
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* MIN/MAX SETTINGS + AUTO-CALIBRACIÓN 4 MESES */}
            {mode === 'MINMAX' && (
              <div className="p-3.5 border-b border-nexus-800 bg-nexus-900/50 text-xs text-slate-300 flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="text-amber-500 w-4 h-4 shrink-0" />
                  <span>
                    Repone stock hasta el <strong>Máximo</strong> cuando está en o debajo del <strong>Mínimo</strong>.
                    {providerKpis.outdatedMinMax > 0 && (
                      <span className="text-amber-300 font-black ml-1.5">
                        ({providerKpis.outdatedMinMax} productos tienen Mín/Máx por debajo de su venta real de 4 meses)
                      </span>
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-3 flex-wrap">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={listSearch}
                      onChange={e => setListSearch(e.target.value)}
                      placeholder="Filtrar producto..."
                      className="bg-nexus-950 border border-nexus-700 rounded-lg pl-8 pr-3 py-1 text-xs text-white font-bold outline-none focus:border-amber-500 w-40"
                    />
                  </div>
                  <button
                    onClick={handleAutoCalibrateMinMax}
                    disabled={isCalibrating}
                    className="bg-amber-600 hover:bg-amber-500 disabled:opacity-50 text-white px-3 py-1.5 rounded-xl font-black text-[11px] uppercase flex items-center gap-1.5 shadow transition-colors"
                    title="Actualiza automáticamente min_stock y max_stock del catálogo usando las ventas reales de los últimos 4 meses"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> {isCalibrating ? 'Calibrando...' : 'Calibrar Mín/Máx (4M)'}
                  </button>
                  {activeModeEditCount > 0 && (
                    <button
                      onClick={resetManualEditsForMode}
                      className="text-amber-300 hover:text-amber-200 bg-amber-950/60 border border-amber-500/40 px-2 py-1 rounded-lg flex items-center gap-1 text-[10px] font-black uppercase"
                    >
                      <RotateCcw className="w-3 h-3" /> Restablecer ({activeModeEditCount})
                    </button>
                  )}
                  <label className="flex items-center gap-1.5 cursor-pointer font-bold">
                    <input
                      type="checkbox"
                      checked={showAllForSupplier}
                      onChange={e => setShowAllForSupplier(e.target.checked)}
                      className="w-4 h-4 rounded"
                    />
                    Catálogo completo
                  </label>
                </div>
              </div>
            )}

            {/* BANNER DE PRODUCTOS FALTANTES / NEGADOS EN CAJA (F4) EN MODO MANUAL */}
            {mode === 'MANUAL' && negadosList.length > 0 && (
              <div className="mx-4 mt-4 p-4 bg-amber-500/10 border border-amber-500/40 rounded-2xl shadow-lg shrink-0">
                <div className="flex justify-between items-center mb-3 flex-wrap gap-2">
                  <div className="flex items-center gap-2">
                    <div className="w-8 h-8 rounded-xl bg-amber-500/20 text-amber-400 flex items-center justify-center font-black">
                      <AlertTriangle className="w-4 h-4" />
                    </div>
                    <div>
                      <h4 className="font-black text-amber-300 text-sm uppercase">Faltantes del Día Solicitados en Caja (F4)</h4>
                      <p className="text-[11px] text-amber-200/70 font-medium">Clientes que pidieron estos productos en mostrador cuando estaban agotados</p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <button
                      onClick={handleAddAllNegadosToManual}
                      className="px-3 py-1.5 bg-amber-500 hover:bg-amber-400 text-slate-950 font-black text-xs rounded-xl shadow-md transition-all flex items-center gap-1.5"
                    >
                      <Plus className="w-3.5 h-3.5" /> AGREGAR TODOS AL PEDIDO
                    </button>
                    <button
                      onClick={handleClearNegados}
                      className="px-3 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-300 font-bold text-xs rounded-xl border border-slate-700 transition-colors"
                    >
                      Marcar Surtidos
                    </button>
                  </div>
                </div>

                <div className="grid grid-cols-1 md:grid-cols-2 gap-2 max-h-40 overflow-y-auto custom-scrollbar pr-1">
                  {negadosList.map((item, idx) => {
                    const qty = item.requested_qty || item.total_qty_needed || 1;
                    return (
                      <div key={idx} className="flex justify-between items-center bg-slate-900/90 border border-amber-500/20 px-3.5 py-2 rounded-xl">
                        <div className="min-w-0 pr-2">
                          <p className="font-black text-white text-xs uppercase truncate">{item.name}</p>
                          <p className="text-[10px] text-slate-400 font-medium truncate">Proveedor: {item.supplier || 'Sin especificar'}</p>
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="px-2 py-0.5 bg-amber-400/20 border border-amber-400/30 text-amber-300 font-mono font-black text-xs rounded-lg">
                            {qty} pz
                          </span>
                          <button
                            onClick={() => handleAddNegadoToManual(item)}
                            className="p-1.5 bg-emerald-600 hover:bg-emerald-500 text-white rounded-lg transition-colors"
                            title="Agregar este faltante al pedido"
                          >
                            <Plus className="w-4 h-4" />
                          </button>
                          <button
                            onClick={() => handleDeleteSingleNegado(item)}
                            className="p-1.5 bg-rose-600/80 hover:bg-rose-500 text-white rounded-lg transition-colors"
                            title="Marcar como surtido y eliminar de la lista"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* MANUAL SEARCH */}
            {mode === 'MANUAL' && (
              <div className="p-4 border-b border-nexus-800 bg-nexus-900/50 relative shrink-0">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-5 h-5 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Buscar producto por nombre o SKU para agregar al pedido libre..."
                    value={manualSearch}
                    onChange={e => setManualSearch(e.target.value)}
                    className="w-full bg-nexus-800 border border-nexus-700 rounded-xl pl-10 pr-4 py-3 text-white focus:ring-2 focus:ring-emerald-500 outline-none font-bold text-sm"
                  />
                </div>
                {searchResults.length > 0 && (
                  <div className="absolute top-full left-4 right-4 mt-1 bg-nexus-900 border border-nexus-700 rounded-xl shadow-2xl z-50 overflow-hidden max-h-60 overflow-y-auto custom-scrollbar">
                    {searchResults.map(p => (
                      <div key={p.id} onClick={() => addToManualCart(p)} className="p-3 border-b border-nexus-800 hover:bg-nexus-800 cursor-pointer flex justify-between items-center transition-colors">
                        <div>
                          <p className="font-black text-white text-xs uppercase">{p.name}</p>
                          <p className="text-[10px] text-slate-400 font-mono">SKU: {p.sku} | Stock Actual: {p.stock} | Costo: ${(p.cost || 0).toFixed(2)}</p>
                        </div>
                        <Plus className="text-emerald-400 w-5 h-5" />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* TIRA RÁPIDA DE PROVEEDORES URGENTES (cuando se ven TODOS en Opción 1) */}
            {mode === 'ESTADISTICAS' && providerFilter === 'TODOS LOS PROVEEDORES' && supplierSummaries.some(s => s.itemsToOrderCount > 0) && (
              <div className="px-4 py-2.5 border-b border-nexus-800/80 bg-[#080d1a] flex items-center gap-2 overflow-x-auto custom-scrollbar shrink-0">
                <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest shrink-0">
                  PROVEEDORES URGENTES:
                </span>
                {supplierSummaries.filter(s => s.itemsToOrderCount > 0).slice(0, 8).map(sup => (
                  <button
                    key={sup.supplier}
                    onClick={() => handleSelectProvider(sup.supplier)}
                    className="shrink-0 bg-nexus-900 hover:bg-blue-950/60 border border-nexus-700 hover:border-blue-500/60 px-2.5 py-1.5 rounded-xl text-[11px] font-bold flex items-center gap-2 transition-colors"
                  >
                    <span className="text-white font-black truncate max-w-[140px]">{sup.supplier}</span>
                    {sup.agotadosCount > 0 && (
                      <span className="bg-rose-600/30 text-rose-300 px-1.5 py-0.2 rounded text-[10px] font-black">
                        {sup.agotadosCount} agot.
                      </span>
                    )}
                    {sup.criticosCount > 0 && (
                      <span className="bg-orange-600/30 text-orange-300 px-1.5 py-0.2 rounded text-[10px] font-black">
                        {sup.criticosCount} crít.
                      </span>
                    )}
                    <span className="text-emerald-400 font-mono font-black">${sup.estimatedInvestment.toFixed(0)}</span>
                  </button>
                ))}
              </div>
            )}

            {/* BANNER DE AYUDA EN PESTAÑA "FALTANTES EN 0 (>30 DÍAS SIN VENTA)" */}
            {mode === 'ESTADISTICAS' && quickFilter === 'ZERO_SILENT' && (
              <div className="px-4 py-3 border-b border-amber-500/30 bg-amber-950/30 flex flex-wrap items-center justify-between gap-3 shrink-0">
                <div className="text-xs text-amber-200 font-bold">
                  <strong className="text-amber-300 uppercase">Faltantes en 0 sin movimiento en 30 días ({providerKpis.zeroSilent}):</strong>{' '}
                  Los productos con ventas previas en los últimos 12 meses ya fueron <strong>rescatados automáticamente</strong> con su velocidad real cuando tenían stock.
                  {providerKpis.zeroNeverSold > 0 && (
                    <span className="text-slate-300 ml-1">
                      ({providerKpis.zeroNeverSold} nunca tuvieron venta registrada — puedes reactivarlos con su Mín/Máx).
                    </span>
                  )}
                </div>
                {providerKpis.zeroNeverSold > 0 && (
                  <button
                    onClick={handleRestockZeroSilentWithMinMax}
                    className="bg-amber-600 hover:bg-amber-500 text-white px-3 py-1.5 rounded-xl font-black text-[11px] uppercase flex items-center gap-1.5 shadow shrink-0"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> Surtir sin historial (Mín/Máx)
                  </button>
                )}
              </div>
            )}

            {/* LIST AREA */}
            <div className="flex-1 overflow-y-auto custom-scrollbar p-4">
              <div className="space-y-3">
                {activeList.map((item) => {
                  const f: ProductForecast | undefined = item.forecast;
                  const riskStyle = f ? getRiskStyle(f.risk) : null;
                  const lineAmount = (item.cost || 0) * (item.orderQty || 0);

                  return (
                    <div
                      key={item.id}
                      className={`bg-[#0b1120] border p-3.5 rounded-2xl flex items-center gap-4 hover:border-nexus-600 transition-all ${
                        f?.risk === 'AGOTADO'
                          ? 'border-rose-500/40'
                          : f?.risk === 'CRITICO'
                          ? 'border-orange-500/35'
                          : 'border-nexus-800'
                      }`}
                    >
                      {/* Icono estado */}
                      <div className={`w-11 h-11 rounded-xl flex items-center justify-center border shrink-0 ${
                        mode === 'ESTADISTICAS' && riskStyle
                          ? riskStyle.iconBg
                          : mode === 'MINMAX'
                          ? 'bg-amber-900/30 text-amber-500 border-amber-500/20'
                          : 'bg-emerald-900/30 text-emerald-500 border-emerald-500/20'
                      }`}>
                        {mode === 'MANUAL' ? <Package className="w-5 h-5" /> : <Truck className="w-5 h-5" />}
                      </div>

                      {/* Info del producto + Telemetría 4 Meses */}
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="font-black text-white text-sm uppercase truncate">{item.name}</h4>

                          {mode === 'ESTADISTICAS' && f && riskStyle && (
                            <>
                              <span className={`text-[10px] font-black px-1.5 py-0.5 rounded-md border ${riskStyle.bg}`}>
                                {riskStyle.label}
                                {isFinite(f.daysOfStock) && f.risk !== 'AGOTADO' ? ` · ${f.daysOfStock.toFixed(1)}d` : ''}
                              </span>
                              <span className={`text-[10px] font-black px-1.5 py-0.5 rounded-md border ${getAbcBadge(f.abcClass)}`} title="Clasificación ABC por ingresos en 4 meses">
                                CLASE {f.abcClass}
                              </span>
                              {f.trend === 'CRECIENDO' && (
                                <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-emerald-500/15 border border-emerald-500/30 text-emerald-300 flex items-center gap-0.5">
                                  <TrendingUp className="w-3 h-3" /> +{Math.round(f.trendPct)}%
                                </span>
                              )}
                              {f.trend === 'BAJANDO' && (
                                <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-slate-700/60 border border-slate-600 text-slate-300 flex items-center gap-0.5">
                                  <TrendingDown className="w-3 h-3" /> {Math.round(f.trendPct)}%
                                </span>
                              )}
                              {f.prolongedStockoutRescued ? (
                                <span
                                  className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-amber-500/25 border border-amber-400/60 text-amber-200"
                                  title={f.reason}
                                >
                                  🔄 FALTANTE {f.daysSinceLastSale}d · ANTES {f.inStockMonthlyAvg.toFixed(1)}/MES
                                </span>
                              ) : f.stockoutProtected ? (
                                <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/40 text-amber-300" title="Venta reciente cayó con stock ≤1; proyección protegida con meses previos para evitar desabasto">
                                  ⚡ PROTEGIDO DESABASTO
                                </span>
                              ) : f.isZeroStockNoRecentSales && f.sold365d === 0 ? (
                                <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-slate-700/60 border border-slate-500/50 text-slate-300">
                                  EN 0 · SIN VENTA EN 12M
                                </span>
                              ) : null}
                              {f.negadoQty > 0 && includeNegados && (
                                <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-fuchsia-500/20 border border-fuchsia-500/40 text-fuchsia-300">
                                  F4 CAJA: +{f.negadoQty}
                                </span>
                              )}
                              {f.inTransitQty > 0 && (
                                <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-cyan-500/20 border border-cyan-500/40 text-cyan-300">
                                  EN TRÁNSITO: {f.inTransitQty}
                                </span>
                              )}
                              {f.parentBoxLabel && (
                                <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-teal-500/20 border border-teal-500/40 text-teal-300">
                                  {f.parentBoxLabel}
                                </span>
                              )}
                              {f.isSporadicOutlier && (
                                <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-slate-700/70 border border-slate-500/50 text-slate-300" title="Venta puntual atípica amortiguada para evitar sobre-inventario">
                                  ESPORÁDICO
                                </span>
                              )}
                              {f.extraProjectionQty > 0 && demandBoostPct > 0 && (
                                <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-emerald-500/20 border border-emerald-500/40 text-emerald-300">
                                  +{f.extraProjectionQty} POR +{demandBoostPct}%
                                </span>
                              )}
                            </>
                          )}

                          {item.orderQty > 0 && (!item.cost || Number(item.cost) <= 0) && (
                            <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-amber-500/20 border border-amber-500/50 text-amber-300" title="Este producto tiene costo $0 en catálogo; actualiza su costo para ver inversión real">
                              SIN COSTO
                            </span>
                          )}

                          {item.isManuallyEdited && (
                            <span className="text-[10px] font-black px-1.5 py-0.5 rounded-md bg-purple-500/20 border border-purple-500/40 text-purple-300">
                              EDITADO (IA: {item.calculatedQty})
                            </span>
                          )}
                        </div>

                        <p className="text-[11px] font-bold text-slate-400 font-mono mt-0.5">
                          SKU: {item.sku} | Costo: ${(item.cost || 0).toFixed(2)}
                          {providerFilter === 'TODOS LOS PROVEEDORES' && f && (
                            <span className="text-slate-500 font-sans ml-2">· {f.supplier}</span>
                          )}
                        </p>

                        {/* Desglose transparente 4 meses en Opción 1 */}
                        {mode === 'ESTADISTICAS' && f && (
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1.5 text-[11px]">
                            <span className="text-slate-400 font-bold">
                              4M:{' '}
                              <span className="font-mono text-slate-300">
                                {f.m1} → {f.m2} → {f.m3} → <strong className="text-white">{f.m4}</strong>
                              </span>
                              <span className="text-blue-400 ml-1.5 font-black">({f.sold120d} pz)</span>
                              {f.sold365d > f.sold120d && (
                                <span className="text-amber-300 ml-1.5 font-bold">
                                  · 12M: {f.sold365d} pz ({f.activeMonths365d}m activos)
                                </span>
                              )}
                            </span>
                            {f.projectedDaily > 0 && (
                              <span className="text-cyan-300 font-bold">
                                Proy: <strong className="text-white">{f.projectedDaily.toFixed(2)}/d</strong>
                              </span>
                            )}
                            {f.targetStock > 0 ? (
                              <span className="text-slate-400 font-bold">
                                Demanda({daysToCover + leadTimeDays}d): <span className="text-slate-200">{Math.ceil(f.projectedDemand)}</span> + Seg: <span className="text-emerald-300">+{Math.ceil(f.safetyStock)}</span> = Meta <strong className="text-white">{f.targetStock} pz</strong>
                                {item.orderQty > 0 && isFinite(f.daysOfStockAfterOrder) && (
                                  <span className="text-indigo-300 ml-1.5">
                                    · Cubre ~{Math.min(99, f.daysOfStockAfterOrder).toFixed(0)}d
                                  </span>
                                )}
                              </span>
                            ) : f.isZeroStockNoRecentSales && (
                              <span className="text-amber-300/90 font-bold">
                                Mín/Máx catálogo: {item.min_stock ?? 1}/{item.max_stock ?? 3}
                                <button
                                  onClick={() => updateOrderQty(item.id!, Math.max(1, Math.min(Number(item.max_stock) || 3, 6)))}
                                  className="ml-2 px-2 py-0.5 bg-amber-600/30 hover:bg-amber-600 text-amber-200 hover:text-white border border-amber-500/50 rounded text-[10px] font-black uppercase transition-colors"
                                >
                                  + Reactivar ({Math.max(1, Math.min(Number(item.max_stock) || 3, 6))} pz)
                                </button>
                              </span>
                            )}
                          </div>
                        )}

                        {/* Comparativa Mín/Máx vs 4 Meses en Opción 2 */}
                        {mode === 'MINMAX' && (
                          <div className="flex flex-wrap items-center gap-2 mt-1 text-[11px] font-bold">
                            <span className="text-amber-400">
                              Configurado: Mín <span className="text-white">{item.min}</span> | Máx <span className="text-white">{item.max}</span>
                            </span>
                            {f && f.sold120d > 0 && (
                              <span className={`px-2 py-0.5 rounded-md text-[10px] font-black border ${
                                f.minMaxOutdated
                                  ? 'bg-rose-500/15 border-rose-500/40 text-rose-300'
                                  : 'bg-emerald-500/10 border-emerald-500/30 text-emerald-300'
                              }`}>
                                4M ({f.sold120d} pz): Sugerido Mín {f.recommendedMin} | Máx {f.recommendedMax}
                                {f.minMaxOutdated ? ' ⚠ RIESGO DESABASTO' : ' ✓ OK'}
                              </span>
                            )}
                          </div>
                        )}
                      </div>

                      {/* Stock Actual */}
                      <div className="text-center px-3.5 border-x border-nexus-800 shrink-0 min-w-[90px]">
                        <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-0.5">Stock</p>
                        <p className={`text-xl font-black ${
                          item.stock <= 0
                            ? 'text-rose-500'
                            : item.stock <= (f?.recommendedMin ?? item.min_stock ?? 5)
                            ? 'text-amber-400'
                            : 'text-slate-200'
                        }`}>
                          {item.stock}
                        </p>
                        {item.stock < 0 && (
                          <span className="text-[9px] font-black text-rose-400 uppercase block">Negativo</span>
                        )}
                      </div>

                      {/* Cantidad a pedir */}
                      <div className="text-center px-2 shrink-0">
                        <p className={`text-[10px] font-black uppercase tracking-widest mb-1 ${mode === 'MANUAL' ? 'text-emerald-400' : 'text-blue-400'}`}>
                          A Pedir
                        </p>
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => updateOrderQty(item.id!, Math.max(0, (item.orderQty || 0) - 1))}
                            className="w-8 h-8 bg-nexus-900 border border-nexus-700 text-white rounded-lg font-black hover:bg-nexus-800 transition-colors"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="0"
                            value={item.orderQty}
                            onChange={(e) => updateOrderQty(item.id!, Number(e.target.value))}
                            className={`w-16 bg-nexus-900 border font-black text-center py-1 rounded-lg focus:outline-none text-base ${
                              item.orderQty > 0
                                ? 'border-blue-500/60 text-white focus:border-blue-400'
                                : 'border-nexus-700 text-slate-500'
                            }`}
                          />
                          <button
                            onClick={() => updateOrderQty(item.id!, (item.orderQty || 0) + 1)}
                            className="w-8 h-8 bg-nexus-900 border border-nexus-700 text-white rounded-lg font-black hover:bg-nexus-800 transition-colors"
                          >
                            +
                          </button>
                        </div>
                      </div>

                      {/* Total Línea (CORREGIDO: muestra $0.00 cuando orderQty es 0) */}
                      <div className="text-right px-3 shrink-0 min-w-[96px]">
                        <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-0.5">Total Línea</p>
                        <p className={`text-base font-black font-mono ${lineAmount > 0 ? 'text-emerald-400' : 'text-slate-600'}`}>
                          ${lineAmount.toFixed(2)}
                        </p>
                      </div>

                      {mode === 'MANUAL' && (
                        <button onClick={() => removeManualItem(item.id!)} className="text-slate-500 hover:text-red-500 transition-colors p-2">
                          <Trash2 className="w-5 h-5" />
                        </button>
                      )}
                    </div>
                  );
                })}

                {activeList.length === 0 && (
                  <div className="py-16 text-center opacity-75">
                    <Truck className={`w-14 h-14 mx-auto mb-3 ${mode === 'MANUAL' ? 'text-emerald-500' : 'text-blue-500'}`} />
                    <h3 className={`text-lg font-black uppercase ${mode === 'MANUAL' ? 'text-emerald-500' : 'text-blue-400'}`}>
                      {mode === 'MANUAL' ? 'Pedido Libre Vacío' : 'Sin Productos en este Filtro'}
                    </h3>
                    <p className="font-bold text-slate-400 mt-1.5 text-xs">
                      {mode === 'ESTADISTICAS'
                        ? 'Todos los artículos de este filtro están cubiertos o prueba activar "Catálogo" para ver todos los productos del proveedor.'
                        : mode === 'MINMAX'
                        ? 'Todos los productos están sobre su stock mínimo. Usa "Calibrar Mín/Máx (4M)" para validar contra ventas reales.'
                        : 'Busca y agrega productos para armar tu pedido libre.'}
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* PANEL LATERAL: RESUMEN Y SEMÁFORO */}
          <div className="w-80 flex flex-col gap-4 shrink-0">
            <div className="bg-nexus-900/40 border border-nexus-800 rounded-2xl p-5 shadow-xl">
              <h3 className="font-black text-slate-400 uppercase tracking-widest text-[11px] mb-2">INVERSIÓN ESTIMADA</h3>
              <div className={`text-4xl font-black mb-3 font-mono ${mode === 'ESTADISTICAS' ? 'text-blue-400' : mode === 'MINMAX' ? 'text-amber-400' : 'text-emerald-400'}`}>
                ${totalCost.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
              </div>

              <div className="space-y-1.5 text-xs font-bold text-slate-400 border-t border-nexus-800/80 pt-3">
                <div className="flex justify-between">
                  <span>Partidas a pedir:</span>
                  <span className="text-white font-black">
                    {itemsToOrder.length}
                    {activeList.length > itemsToOrder.length && (
                      <span className="text-slate-500 font-normal ml-1">/ {activeList.length}</span>
                    )}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span>Total de Piezas:</span>
                  <span className="text-emerald-400 font-black">{totalPieces} pzas</span>
                </div>
                {missingCostItemsCount > 0 && (
                  <p className="text-[10px] text-amber-300 bg-amber-950/50 border border-amber-500/30 rounded-lg px-2 py-1 mt-1.5">
                    ⚠ {missingCostItemsCount} producto(s) con costo $0 en catálogo.
                  </p>
                )}
              </div>

              {/* Semáforo del proveedor seleccionado */}
              {mode !== 'MANUAL' && (
                <div className="grid grid-cols-3 gap-2 mt-3.5 pt-3 border-t border-nexus-800/80 text-center">
                  <div className="bg-rose-950/40 border border-rose-500/30 rounded-xl py-1.5">
                    <p className="text-base font-black text-rose-400 leading-none">{providerKpis.agotados}</p>
                    <p className="text-[9px] font-black text-rose-300/80 uppercase mt-1">Agotados</p>
                  </div>
                  <div className="bg-orange-950/40 border border-orange-500/30 rounded-xl py-1.5">
                    <p className="text-base font-black text-orange-400 leading-none">{providerKpis.criticos}</p>
                    <p className="text-[9px] font-black text-orange-300/80 uppercase mt-1">Críticos</p>
                  </div>
                  <div className="bg-blue-950/40 border border-blue-500/30 rounded-xl py-1.5">
                    <p className="text-base font-black text-blue-400 leading-none">{providerKpis.reponer}</p>
                    <p className="text-[9px] font-black text-blue-300/80 uppercase mt-1">Reponer</p>
                  </div>
                </div>
              )}
            </div>

            {/* SIMULADOR DE ESCENARIOS: ¿Y SI SE VENDE MÁS? */}
            {mode === 'ESTADISTICAS' && (
              <div className="bg-nexus-900/40 border border-emerald-500/30 rounded-2xl p-4 shadow-lg">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="font-black text-emerald-300 text-[11px] uppercase tracking-wider flex items-center gap-1.5">
                    <TrendingUp className="w-3.5 h-3.5" /> PROYECCIÓN SI SE VENDE MÁS
                  </h4>
                  <span className="text-[10px] font-black text-slate-400">1 clic</span>
                </div>
                <div className="space-y-1.5">
                  {demandScenarios.map(sc => {
                    const isSelected = demandBoostPct === sc.boostPct;
                    return (
                      <button
                        key={sc.boostPct}
                        onClick={() => {
                          setDemandBoostPct(sc.boostPct);
                          persistCurrentSupplierPref(daysToCover, leadTimeDays, serviceLevel, sc.boostPct);
                        }}
                        className={`w-full text-left px-2.5 py-2 rounded-xl border transition-all flex items-center justify-between ${
                          isSelected
                            ? 'bg-emerald-600/20 border-emerald-500 text-white shadow'
                            : 'bg-nexus-950/60 border-nexus-800 text-slate-300 hover:border-nexus-600'
                        }`}
                      >
                        <div>
                          <p className="text-[11px] font-black leading-tight">{sc.label}</p>
                          <p className="text-[10px] text-slate-400 font-bold">
                            {sc.totalPieces} pz
                            {sc.extraPiecesVsBase > 0 && (
                              <span className="text-emerald-400 ml-1">(+{sc.extraPiecesVsBase} extra)</span>
                            )}
                          </p>
                        </div>
                        <div className="text-right">
                          <p className={`text-xs font-mono font-black ${isSelected ? 'text-emerald-300' : 'text-slate-200'}`}>
                            ${sc.totalInvestment.toLocaleString('es-MX', { maximumFractionDigits: 0 })}
                          </p>
                          {sc.extraInvestmentVsBase > 0 && (
                            <p className="text-[9px] font-mono text-emerald-400/80">
                              +${sc.extraInvestmentVsBase.toLocaleString('es-MX', { maximumFractionDigits: 0 })}
                            </p>
                          )}
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            )}

            <div className="bg-nexus-900/30 border border-nexus-800 rounded-2xl p-4 flex flex-col justify-between">
              <div className="w-full space-y-2">
                <button
                  onClick={() => setShowSupplierOverviewModal(true)}
                  className="w-full bg-indigo-600/20 hover:bg-indigo-600/30 text-indigo-300 border border-indigo-500/40 py-2.5 rounded-xl font-black text-xs uppercase flex items-center justify-center gap-2 transition-colors"
                >
                  <Building2 className="w-4 h-4" /> RESUMEN POR PROVEEDOR
                </button>
                <button onClick={handleExportExcel} className="w-full bg-[#25D366] hover:bg-[#20b858] text-white py-2.5 rounded-xl font-black text-xs uppercase flex items-center justify-center gap-2 shadow-lg shadow-[#25D366]/20 transition-colors">
                  <FileSpreadsheet className="w-4 h-4" /> DESCARGAR EXCEL
                </button>
                <button onClick={sendWhatsapp} className="w-full bg-nexus-800 hover:bg-nexus-700 text-[#25D366] border border-[#25D366]/30 py-2.5 rounded-xl font-black text-xs uppercase flex items-center justify-center gap-2 transition-colors">
                  <MessageCircle className="w-4 h-4" /> ENVIAR POR WHATSAPP
                </button>
                <button onClick={generateOrder} className="w-full bg-blue-600 hover:bg-blue-500 text-white py-3 rounded-xl font-black text-xs uppercase flex items-center justify-center gap-2 shadow-lg shadow-blue-600/20 transition-colors">
                  <ShoppingCart className="w-4 h-4" /> {editingOrderId ? 'ACTUALIZAR ORDEN' : 'GUARDAR EN COMPRAS'}
                </button>
              </div>
            </div>
          </div>
        </div>

      </div>

      {/* MODAL: RESUMEN POR PROVEEDOR (SEMÁFORO ANTI-DESABASTO) */}
      {showSupplierOverviewModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#0b1120] border border-nexus-700 w-full max-w-5xl rounded-3xl overflow-hidden shadow-2xl flex flex-col max-h-[85vh]">
            <div className="p-5 bg-nexus-900/90 border-b border-nexus-800 flex justify-between items-center">
              <div className="flex items-center gap-3">
                <Building2 className="w-7 h-7 text-indigo-400" />
                <div>
                  <h3 className="font-black text-lg text-white uppercase tracking-wider">
                    Diagnóstico de Pedidos por Proveedor (Últimos {daysToAnalyze} Días)
                  </h3>
                  <p className="text-slate-400 text-xs font-bold">
                    ORDENADOS POR URGENCIA DE DESABASTO · COBERTURA {daysToCover}D (+{leadTimeDays}D ENTREGA) · PROTECCIÓN {serviceLevel}%
                  </p>
                </div>
              </div>
              <button onClick={() => setShowSupplierOverviewModal(false)} className="text-slate-400 hover:text-white p-2 rounded-xl hover:bg-nexus-800 transition-colors">
                <X className="w-6 h-6" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto p-5 custom-scrollbar">
              <table className="w-full text-left">
                <thead className="bg-nexus-900 border-b border-nexus-800 sticky top-0 z-10">
                  <tr>
                    <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest">PROVEEDOR</th>
                    <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center">CICLO DETECTADO</th>
                    <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center">AGOTADOS</th>
                    <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center">CRÍTICOS</th>
                    <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center">A PEDIR</th>
                    <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest text-right">INVERSIÓN EST.</th>
                    <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center">ACCIÓN</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-nexus-800/60">
                  {supplierSummaries.map(sup => (
                    <tr key={sup.supplier} className="hover:bg-nexus-800/40 transition-colors">
                      <td className="p-3">
                        <p className="text-white font-black text-xs uppercase">{sup.supplier}</p>
                        <p className="text-[10px] text-slate-400 font-bold">{sup.totalProducts} productos en catálogo</p>
                      </td>
                      <td className="p-3 text-center text-xs font-bold text-cyan-300">
                        {sup.detectedCadenceDays ? `Cada ~${sup.detectedCadenceDays}d` : <span className="text-slate-500">—</span>}
                      </td>
                      <td className="p-3 text-center">
                        <span className={`px-2 py-0.5 rounded-lg text-xs font-black ${sup.agotadosCount > 0 ? 'bg-rose-500/20 text-rose-300 border border-rose-500/40' : 'text-slate-500'}`}>
                          {sup.agotadosCount}
                        </span>
                      </td>
                      <td className="p-3 text-center">
                        <span className={`px-2 py-0.5 rounded-lg text-xs font-black ${sup.criticosCount > 0 ? 'bg-orange-500/20 text-orange-300 border border-orange-500/40' : 'text-slate-500'}`}>
                          {sup.criticosCount}
                        </span>
                      </td>
                      <td className="p-3 text-center text-xs font-bold text-slate-200">
                        {sup.itemsToOrderCount} part · <span className="text-blue-400 font-black">{sup.totalPieces} pz</span>
                      </td>
                      <td className="p-3 text-right font-mono font-black text-emerald-400 text-xs">
                        ${sup.estimatedInvestment.toLocaleString('es-MX', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
                      </td>
                      <td className="p-3 text-center">
                        <button
                          onClick={() => {
                            handleSelectProvider(sup.supplier);
                            setMode('ESTADISTICAS');
                            setQuickFilter('TO_ORDER');
                            setShowAllForSupplier(false);
                            setShowSupplierOverviewModal(false);
                          }}
                          className="bg-blue-600 hover:bg-blue-500 text-white px-3 py-1.5 rounded-lg text-xs font-black uppercase transition-colors"
                        >
                          Armar Pedido
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* MODAL DE ÓRDENES GUARDADAS */}
      {showSavedOrdersModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#0b1120] border border-nexus-700 w-full max-w-4xl rounded-3xl overflow-hidden shadow-2xl flex flex-col max-h-[85vh]">

            <div className="p-6 bg-nexus-900/90 border-b border-nexus-800 flex justify-between items-center">
              <div className="flex items-center gap-3">
                <FileText className="w-7 h-7 text-blue-400" />
                <div>
                  <h3 className="font-black text-xl text-white uppercase tracking-wider">Órdenes de Compra Guardadas</h3>
                  <p className="text-slate-400 text-xs font-bold">CARGA, EDITA O ENVÍA PEDIDOS A ENTRADA DE MERCADERÍA</p>
                </div>
              </div>
              <button onClick={() => setShowSavedOrdersModal(false)} className="text-slate-400 hover:text-white p-2 rounded-xl hover:bg-nexus-800 transition-colors">
                <X className="w-6 h-6" />
              </button>
            </div>

            <div className="p-4 bg-nexus-900/50 border-b border-nexus-800 flex flex-col sm:flex-row gap-4 items-center justify-between">
              <div className="flex bg-nexus-950 p-1 rounded-xl border border-nexus-800">
                <button
                  onClick={() => setOrdersTab('PENDIENTES')}
                  className={`px-4 py-2 rounded-lg text-xs font-black transition-colors ${
                    ordersTab === 'PENDIENTES'
                      ? 'bg-blue-600 text-white shadow-md'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  PENDIENTES DE PEDIR ({pendingOrders.length})
                </button>
                <button
                  onClick={() => setOrdersTab('RECIBIDAS')}
                  className={`px-4 py-2 rounded-lg text-xs font-black transition-colors ${
                    ordersTab === 'RECIBIDAS'
                      ? 'bg-emerald-600 text-white shadow-md'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  HISTORIAL RECIBIDAS ({receivedOrders.length})
                </button>
              </div>

              <div className="relative w-full sm:w-72">
                <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={savedOrdersSearch}
                  onChange={e => setSavedOrdersSearch(e.target.value)}
                  placeholder="Buscar por folio o proveedor..."
                  className="w-full bg-[#0b1120] border border-nexus-700 text-white pl-9 pr-4 py-2 rounded-xl text-xs font-bold outline-none focus:border-blue-500"
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto p-6 custom-scrollbar">
              {filteredSavedOrders.length === 0 ? (
                <div className="py-16 text-center text-slate-500 font-bold">
                  {ordersTab === 'PENDIENTES'
                    ? 'No hay pedidos pendientes de comprar. Las entradas ya recibidas se archivan en el almacén.'
                    : 'No hay órdenes recibidas registradas en el historial.'}
                </div>
              ) : (
                <table className="w-full text-left">
                  <thead className="bg-nexus-900 border-b border-nexus-800 sticky top-0 z-10">
                    <tr>
                      <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest">FOLIO</th>
                      <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest">FECHA</th>
                      <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest">PROVEEDOR</th>
                      <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center">PARTIDAS / PIEZAS</th>
                      <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest text-right">TOTAL</th>
                      <th className="p-3 text-[10px] font-black text-slate-400 uppercase tracking-widest text-center">ACCIONES</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-nexus-800/60">
                    {filteredSavedOrders.map(ord => {
                      const pieces = (ord.items || []).reduce((s: number, i: any) => s + (i.qty || 0), 0);
                      const itemsCount = (ord.items || []).length;
                      return (
                        <tr key={ord.id || ord.folio} className="hover:bg-nexus-800/40 transition-colors">
                          <td className="p-3 font-mono font-bold text-blue-400 text-xs">
                            {ord.folio}
                            {ord.status === 'RECIBIDA' && (
                              <span className="ml-2 text-[9px] bg-emerald-900/60 text-emerald-400 px-1.5 py-0.5 rounded border border-emerald-700/50">
                                SURTIDA
                              </span>
                            )}
                          </td>
                          <td className="p-3 text-slate-300 text-xs font-bold">{new Date(ord.date).toLocaleDateString('es-MX')}</td>
                          <td className="p-3 text-white text-xs font-black uppercase">{ord.provider || 'TODOS'}</td>
                          <td className="p-3 text-center text-xs font-bold text-slate-300">{itemsCount} part / {pieces} pzs</td>
                          <td className="p-3 text-right font-mono font-black text-emerald-400 text-xs">${(ord.total || 0).toFixed(2)}</td>
                          <td className="p-3">
                            <div className="flex items-center justify-center gap-2">
                              {ordersTab === 'PENDIENTES' ? (
                                <>
                                  <button
                                    onClick={() => handleLoadSavedOrder(ord)}
                                    className="bg-blue-900/40 hover:bg-blue-600 text-blue-300 hover:text-white border border-blue-700/50 px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors"
                                    title="Cargar orden para modificar cantidades o agregar productos"
                                  >
                                    <Edit3 className="w-3.5 h-3.5" /> Editar
                                  </button>
                                  <button
                                    onClick={() => handleTransferToEntradas(ord)}
                                    className="bg-emerald-900/40 hover:bg-emerald-600 text-emerald-300 hover:text-white border border-emerald-700/50 px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors"
                                    title="Enviar esta orden a Entrada de Mercadería para recibir stock"
                                  >
                                    <Truck className="w-3.5 h-3.5" /> Cargar en Entradas
                                  </button>
                                  <button
                                    onClick={() => ord.id && handleMarkAsReceived(ord.id)}
                                    className="bg-purple-900/40 hover:bg-purple-600 text-purple-300 hover:text-white border border-purple-700/50 px-2 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors"
                                    title="Marcar orden como surtida/recibida sin pasar por almacén"
                                  >
                                    ✓ Recibida
                                  </button>
                                </>
                              ) : (
                                <button
                                  onClick={() => handleLoadSavedOrder(ord)}
                                  className="bg-nexus-800 hover:bg-nexus-700 text-slate-300 hover:text-white border border-nexus-700 px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1 transition-colors"
                                  title="Ver detalles o volver a usar como borrador"
                                >
                                  <Edit3 className="w-3.5 h-3.5" /> Ver / Reusar
                                </button>
                              )}
                              <button
                                onClick={() => ord.id && handleDeleteSavedOrder(ord.id)}
                                className="p-1.5 text-red-400 hover:bg-red-900/40 rounded-lg transition-colors border border-red-900/30"
                                title="Eliminar orden guardada"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

          </div>
        </div>
      )}

    </div>
  );
}
