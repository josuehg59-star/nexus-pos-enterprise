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
  const [daysToAnalyze, setDaysToAnalyze] = useState(120);
  const [daysToCover, setDaysToCover] = useState(15);
  const [leadTimeDays, setLeadTimeDays] = useState(2);
  const [serviceLevel, setServiceLevel] = useState<ServiceLevel>('95');
  const [demandBoostPct, setDemandBoostPct] = useState(0);
  const [deductInTransit, setDeductInTransit] = useState(true);
  const [includeNegados, setIncludeNegados] = useState(true);
  const [rescueZeroStockOutages, setRescueZeroStockOutages] = useState(true);
  const [showAllForSupplier, setShowAllForSupplier] = useState(false);
  const [quickFilter, setQuickFilter] = useState<QuickFilter>('TO_ORDER');
  const [listSearch, setListSearch] = useState('');
  const [showSupplierOverviewModal, setShowSupplierOverviewModal] = useState(false);
  const [supplierPrefs, setSupplierPrefs] = useState<Record<string, SupplierPref>>(() => loadSupplierPrefs());

  // MANUAL State
  const [manualSearch, setManualSearch] = useState('');
  const [manualCart, setManualCart] = useState<(Product & { orderQty: number })[]>([]);
  const [negadosList, setNegadosList] = useState<any[]>([]);

  // Cantidades editadas separadas por modo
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

  useEffect(() => {
    try {
      const local = JSON.parse(localStorage.getItem('nexus_productos_negados') || '[]');
      if (Array.isArray(local)) setNegadosList(local);
    } catch {}
  }, [mode]);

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

  const provIdToName = useMemo(() => buildProviderNameMap(providers), [providers]);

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

  const salesIndex = useMemo(() => buildSalesIndex(products, tickets, kardex), [products, tickets, kardex]);
  const supplierCadences = useMemo(() => detectSupplierCadences(savedCompras), [savedCompras]);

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

  const inTransitMap = useMemo(
    () => buildInTransitMap(pendingOrders, editingOrderId),
    [pendingOrders, editingOrderId]
  );
  const negadosMap = useMemo(() => buildNegadosMap(negadosList), [negadosList]);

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

  const forecastByProductId = useMemo(() => {
    const map = new Map<number, ProductForecast>();
    allForecasts.forEach(f => {
      if (f.product.id) map.set(f.product.id, f);
    });
    return map;
  }, [allForecasts]);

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

  const filteredProducts = useMemo(() => {
    if (providerFilter === 'TODOS LOS PROVEEDORES') return products;
    const targetProv = providerFilter.trim().toUpperCase();
    return products.filter(p => resolveProductSupplier(p, provIdToName) === targetProv);
  }, [products, providerFilter, provIdToName]);

  const providerForecasts = useMemo(() => {
    if (providerFilter === 'TODOS LOS PROVEEDORES') return allForecasts;
    const targetProv = providerFilter.trim().toUpperCase();
    return allForecasts.filter(f => f.supplier === targetProv);
  }, [allForecasts, providerFilter]);

  const providerKpis = useMemo(() => {
    let agotados = 0, criticos = 0, reponer = 0, outdatedMinMax = 0, zeroSilent = 0;
    for (const f of providerForecasts) {
      if (f.risk === 'AGOTADO') agotados++;
      else if (f.risk === 'CRITICO') criticos++;
      else if (f.risk === 'REPONER') reponer++;
      if (f.minMaxOutdated) outdatedMinMax++;
      if (f.isZeroStockNoRecentSales) zeroSilent++;
    }
    return { agotados, criticos, reponer, outdatedMinMax, zeroSilent };
  }, [providerForecasts]);

  const demandScenarios = useMemo(
    () => computeDemandScenarios(providerForecasts, forecastConfig),
    [providerForecasts, forecastConfig]
  );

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

    return providerForecasts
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
            String(item.sku || '').toLowerCase().includes(q);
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
      })
      .sort((a, b) => {
        const rDiff = (riskPriority[a.forecast.risk] ?? 9) - (riskPriority[b.forecast.risk] ?? 9);
        if (rDiff !== 0) return rDiff;
        if (b.orderQty !== a.orderQty) return b.orderQty - a.orderQty;
        return b.forecast.sold120d - a.forecast.sold120d;
      });
  }, [mode, providerForecasts, customQtyByMode.ESTADISTICAS, showAllForSupplier, quickFilter, listSearch]);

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
      if ((b.orderQty > 0 ? 1 : 0) !== (a.orderQty > 0 ? 1 : 0)) {
        return (b.orderQty > 0 ? 1 : 0) - (a.orderQty > 0 ? 1 : 0);
      }
      return (a.stock - a.min) - (b.stock - b.min);
    });
  }, [mode, filteredProducts, customQtyByMode.MINMAX, showAllForSupplier, listSearch, forecastByProductId]);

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
    showToast('✓ Cantidades restablecidas a las sugerencias IA.');
  };

  const removeManualItem = (id: number) => {
    setManualCart(cart => cart.filter(item => item.id !== id));
  };

  const handleAutoCalibrateMinMax = async () => {
    const candidates = providerForecasts.filter(f => f.product.id && f.sold120d > 0);
    if (candidates.length === 0) {
      showToast('⚠️ No hay productos con ventas en los últimos 4 meses para calibrar.');
      return;
    }

    const confirmed = window.confirm(
      `⚡ AUTO-CALIBRAR MÍN/MÁX CON VENTAS DE 4 MESES\n\n` +
      `Se actualizarán ${candidates.length} productos con venta (${providerFilter}).\n` +
      `Cobertura: ${daysToCover}d · Entrega: ${leadTimeDays}d · Protección: ${serviceLevel}%.\n\n` +
      `¿Deseas continuar?`
    );
    if (!confirmed) return;

    setIsCalibrating(true);
    try {
      let updatedCount = 0;
      await db.transaction('rw', db.products, async () => {
        for (const f of candidates) {
          if (!f.product.id) continue;
          if ((f.product.min_stock ?? 0) !== f.recommendedMin || (f.product.max_stock ?? 0) !== f.recommendedMax) {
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
      showToast(`✅ Mín/Máx calibrados con 4M en ${updatedCount} productos.`, 4000);
    } catch (err) {
      console.error(err);
      showToast('❌ Error al calibrar Mín/Máx.');
    } finally {
      setIsCalibrating(false);
    }
  };

  const activeList: any[] = mode === 'ESTADISTICAS'
    ? statSuggestions
    : (mode === 'MINMAX' ? minMaxSuggestions : manualCart);

  const itemsToOrder = useMemo(() => activeList.filter(i => (i.orderQty || 0) > 0), [activeList]);
  const totalCost = itemsToOrder.reduce((sum, item) => sum + ((item.cost || 0) * (item.orderQty || 0)), 0);
  const totalPieces = itemsToOrder.reduce((sum, item) => sum + (item.orderQty || 0), 0);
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
      showToast(`✅ ¡Orden #${folioToUse} actualizada (${itemsToOrder.length} partidas · ${totalPieces} pzas)!`, 4000);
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
      showToast(`✅ ¡Orden #${folioToUse} guardada (${itemsToOrder.length} partidas · ${totalPieces} pzas)!`, 4000);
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
        loadedCart.push({ ...dbP, cost: item.cost ?? dbP.cost, orderQty: item.qty || 1 });
      } else {
        loadedCart.push({
          id: Math.floor(Math.random() * -10000),
          sku: item.sku || 'N/A',
          name: item.name || 'PRODUCTO',
          category: 'General',
          price: item.price || 0,
          cost: item.cost || 0,
          stock: 0,
          status: 'ACTIVO',
          orderQty: item.qty || 1
        });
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
      const dbP = prodSkuMap.get(String(item.sku || '').trim().toLowerCase()) || prodNameMap.get(String(item.name || '').trim().toLowerCase());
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

    alert(`¡Orden #${order.folio} lista para cargarse!\n\nAbre "Entradas" en el menú para procesar la llegada.`);
    setShowSavedOrdersModal(false);
  };

  const handleDeleteSavedOrder = async (id: number) => {
    if (window.confirm('¿Seguro que deseas eliminar esta Orden de Compra guardada?')) {
      await db.compras.delete(id);
      notifyDataMutation();
    }
  };

  const handleMarkAsReceived = async (id: number) => {
    await db.compras.update(id, { status: 'RECIBIDA', fechaRecepcion: new Date().toISOString() });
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
        ['ORDEN DE COMPRA INTELIGENTE / PROYECCIÓN 4 MESES'],
        ['Empresa:', companyName],
        ['Dirección:', address],
        ['Proveedor:', providerFilter],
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
            item.sku, item.name, f.abcClass, f.risk, f.sold120d, Number(f.projectedDaily.toFixed(2)),
            item.stock, isFinite(f.daysOfStock) ? Number(f.daysOfStock.toFixed(1)) : 'N/A',
            Math.ceil(f.safetyStock), item.orderQty, item.cost || 0, itemTotal
          ]);
        } else {
          wsData.push([item.sku, item.name, item.stock, item.orderQty, item.cost || 0, itemTotal]);
        }
      });

      if (includeForecastCols) {
        wsData.push(['TOTAL PEDIDO:', '', '', '', '', '', '', '', '', totalPieces, '', totalCost]);
      } else {
        wsData.push(['TOTAL PEDIDO:', '', '', totalPieces, '', totalCost]);
      }

      const ws = XLSX.utils.aoa_to_sheet(wsData);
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
    window.open(waUrl, '_blank');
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
            body { font-family: Arial, Helvetica, sans-serif; font-size: 8px; width: 54mm; margin: 0 auto; padding: 2mm 1mm; background: #fff !important; }
            h2, h3, p { margin: 1px 0; text-align: center; text-transform: uppercase; }
            table { width: 100%; border-collapse: collapse; margin-top: 2px; font-size: 7.5px; table-layout: fixed; }
            th { border-bottom: 1px solid #000 !important; text-align: left; padding: 1px 0; }
            td { padding: 1px 0; vertical-align: top; line-height: 1.15; }
            .c-qty { width: 14%; text-align: center; }
            .c-desc { width: 58%; text-transform: uppercase; word-break: break-word; padding: 1px 2px; }
            .c-tot { width: 28%; text-align: right; }
            .divider { border-top: 1px dashed #000 !important; margin: 3px 0; }
            .grand { display: flex; justify-content: space-between; font-size: 11px; font-weight: 900 !important; margin-top: 2px; }
          </style>
        </head>
        <body>
          <h2>${companyName}</h2>
          <h3>ORDEN DE COMPRA</h3>
          <p>PROV: ${providerFilter} | ${dateStr}</p>
          <div class="divider"></div>
          <table><thead><tr><th class="c-qty">CANT</th><th class="c-desc">DESCRIPCIÓN</th><th class="c-tot">TOTAL</th></tr></thead><tbody>${itemRows}</tbody></table>
          <div class="divider"></div>
          <div class="grand"><span>TOTAL GENERAL:</span><span>$${totalCost.toFixed(2)}</span></div>
          <script>window.onload = function() { window.print(); setTimeout(function() { window.close(); }, 500); };</script>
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
        <head><title>Orden_Compra_${folio}</title>
          <style>
            @page { size: letter; margin: 15mm; }
            body { font-family: Arial, sans-serif; color: #1e293b; margin: 0; padding: 20px; }
            table { width: 100%; border-collapse: collapse; margin-bottom: 20px; font-size: 12px; }
            th { background-color: #1e293b; color: #fff; text-align: left; padding: 10px 8px; font-size: 11px; }
            td { border-bottom: 1px solid #e2e8f0; }
          </style>
        </head>
        <body>
          <h2>${companyName} — ORDEN DE COMPRA #${folio}</h2>
          <p>${address} | Proveedor: <strong>${providerFilter}</strong> | ${dateStr}</p>
          <table><thead><tr><th>SKU</th><th>DESCRIPCIÓN</th><th style="text-align:center;">CANT.</th><th style="text-align:right;">COSTO</th><th style="text-align:right;">TOTAL</th></tr></thead><tbody>${rowsHtml}</tbody></table>
          <h3 style="text-align:right;">TOTAL (${itemsToOrder.length} partidas · ${totalPieces} pzas): $${totalCost.toFixed(2)} MXN</h3>
          <script>window.onload = function() { window.print(); };</script>
        </body>
      </html>
    `);
    w.document.close();
  };

  const getRiskStyle = (risk: ProductForecast['risk']) => {
    switch (risk) {
      case 'AGOTADO': return { bg: 'bg-rose-500/20 border-rose-500/50 text-rose-300', label: 'AGOTADO' };
      case 'CRITICO': return { bg: 'bg-orange-500/20 border-orange-500/50 text-orange-300', label: 'CRÍTICO' };
      case 'REPONER': return { bg: 'bg-blue-500/20 border-blue-500/40 text-blue-300', label: 'REPONER' };
      case 'OPTIMO': return { bg: 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300', label: 'ÓPTIMO' };
      default: return { bg: 'bg-slate-700/40 border-slate-600/40 text-slate-400', label: 'SIN VENTAS' };
    }
  };

  return (
    <div className="flex-1 flex flex-col h-full bg-[#0b1120] text-slate-200 overflow-hidden">

      {/* HEADER ADAPTABLE */}
      <div className="bg-nexus-900/70 border-b border-nexus-800 shrink-0 p-3 sm:px-6 sm:py-3.5 backdrop-blur-md">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex items-center gap-2.5">
            <div className="p-2 bg-blue-600/20 text-blue-400 rounded-xl border border-blue-500/30">
              <BrainCircuit className="w-5 h-5 sm:w-6 sm:h-6" />
            </div>
            <div>
              <h2 className="font-black text-sm sm:text-lg tracking-wider text-white">
                ÓRDENES DE COMPRA <span className="text-blue-400">(IA 4M)</span>
              </h2>
              <p className="text-slate-400 text-[10px] font-bold uppercase tracking-wider hidden sm:block">
                PROYECCIÓN ANTI-DESABASTO · {salesIndex.analyzedTicketsCount.toLocaleString('es-MX')} TICKETS
              </p>
            </div>
          </div>

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1 sm:pb-0 custom-scrollbar">
            <button
              onClick={() => setShowSupplierOverviewModal(true)}
              className="bg-indigo-950/70 hover:bg-indigo-900 text-indigo-200 border border-indigo-500/40 px-3 py-1.5 rounded-xl font-black text-[11px] uppercase flex items-center gap-1.5 transition-colors shrink-0"
            >
              <Building2 className="w-3.5 h-3.5 text-indigo-400" /> PROVS
              {urgentSuppliersCount > 0 && (
                <span className="bg-rose-600 text-white text-[9px] font-black px-1.5 py-0.2 rounded-full">
                  {urgentSuppliersCount}
                </span>
              )}
            </button>
            <button
              onClick={() => setShowSavedOrdersModal(true)}
              className="bg-nexus-800 hover:bg-nexus-700 text-slate-200 border border-nexus-700 px-3 py-1.5 rounded-xl font-black text-[11px] uppercase flex items-center gap-1.5 transition-colors shrink-0"
            >
              <FileText className="w-3.5 h-3.5 text-blue-400" /> GUARDADAS
              {pendingOrders.length > 0 && (
                <span className="bg-blue-600 text-white text-[9px] font-black px-1.5 py-0.2 rounded-full">
                  {pendingOrders.length}
                </span>
              )}
            </button>
            <button onClick={handlePrintTicket} className="bg-amber-600 hover:bg-amber-500 text-white px-3 py-1.5 rounded-xl font-black text-[11px] uppercase flex items-center gap-1.5 shadow-md transition-colors shrink-0">
              <Printer className="w-3.5 h-3.5" /> TICKET
            </button>
            <button onClick={handleExportPDF} className="bg-purple-600 hover:bg-purple-500 text-white px-3 py-1.5 rounded-xl font-black text-[11px] uppercase flex items-center gap-1.5 shadow-md transition-colors shrink-0">
              <FileText className="w-3.5 h-3.5" /> PDF
            </button>
            <button onClick={handleExportExcel} className="bg-[#25D366] hover:bg-[#20b858] text-white px-3 py-1.5 rounded-xl font-black text-[11px] uppercase flex items-center gap-1.5 shadow-md transition-colors shrink-0">
              <FileSpreadsheet className="w-3.5 h-3.5" /> EXCEL
            </button>
            <button onClick={sendWhatsapp} className="bg-[#25D366]/20 text-[#25D366] border border-[#25D366]/30 px-3 py-1.5 rounded-xl font-black text-[11px] uppercase flex items-center gap-1.5 hover:bg-[#25D366]/30 transition-colors shrink-0">
              <MessageCircle className="w-3.5 h-3.5" /> WA
            </button>
            <button onClick={generateOrder} className="bg-blue-600 hover:bg-blue-500 text-white px-4 py-1.5 rounded-xl font-black text-[11px] uppercase flex items-center gap-1.5 shadow-md transition-colors shrink-0">
              <ShoppingCart className="w-3.5 h-3.5" /> {editingOrderId ? 'ACTUALIZAR' : 'GUARDAR'}
            </button>
          </div>
        </div>
      </div>

      <div className="flex-1 flex flex-col overflow-y-auto p-3 sm:p-5 gap-3 sm:gap-4">

        {toastMsg && (
          <div className="bg-emerald-950 border border-emerald-500/60 p-3 rounded-2xl flex items-center justify-between text-emerald-200 text-xs font-black shrink-0 shadow-lg">
            <span>{toastMsg}</span>
            <button onClick={() => setToastMsg(null)} className="text-emerald-400 hover:text-white p-1">
              <X className="w-4 h-4" />
            </button>
          </div>
        )}

        {editingOrderId && (
          <div className="bg-amber-950/80 border border-amber-500/50 p-2.5 sm:p-3 rounded-2xl flex flex-col sm:flex-row justify-between items-start sm:items-center gap-2 text-amber-200 text-xs font-bold shrink-0">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-400 shrink-0" />
              <span>EDITANDO ORDEN <strong className="text-white font-mono">#{editingFolio}</strong>.</span>
            </div>
            <button onClick={clearWorkingOrder} className="bg-amber-900/80 hover:bg-amber-800 border border-amber-500 text-amber-100 px-3 py-1 rounded-xl text-[11px] font-black uppercase">
              Cancelar Edición
            </button>
          </div>
        )}

        {/* BARRA DE MODOS Y PROVEEDOR */}
        <div className="flex flex-col sm:flex-row justify-between items-stretch sm:items-center gap-2.5 bg-nexus-900/40 border border-nexus-800 p-2.5 sm:p-3.5 rounded-2xl shrink-0">
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => setMode('ESTADISTICAS')}
              className={`px-3 py-2 rounded-xl font-black text-[11px] uppercase flex items-center gap-1.5 transition-colors ${mode === 'ESTADISTICAS' ? 'bg-blue-600 text-white shadow-md' : 'bg-nexus-900/80 text-slate-400 hover:bg-nexus-800'}`}
            >
              <TrendingUp className="w-3.5 h-3.5" /> PROYECCIÓN IA (4M)
            </button>
            <button
              onClick={() => setMode('MINMAX')}
              className={`px-3 py-2 rounded-xl font-black text-[11px] uppercase flex items-center gap-1.5 transition-colors ${mode === 'MINMAX' ? 'bg-amber-600 text-white shadow-md' : 'bg-nexus-900/80 text-slate-400 hover:bg-nexus-800'}`}
            >
              <AlertTriangle className="w-3.5 h-3.5" /> MÍN / MÁX
            </button>
            <button
              onClick={() => setMode('MANUAL')}
              className={`px-3 py-2 rounded-xl font-black text-[11px] uppercase flex items-center gap-1.5 transition-colors ${mode === 'MANUAL' ? 'bg-emerald-600 text-white shadow-md' : 'bg-nexus-900/80 text-slate-400 hover:bg-nexus-800'}`}
            >
              <Package className="w-3.5 h-3.5" /> MANUAL
            </button>
          </div>

          <div className="flex items-center gap-2 w-full sm:w-auto">
            <label className="text-[10px] font-black text-slate-400 uppercase tracking-widest flex items-center gap-1 shrink-0">
              <Filter className="w-3 h-3 text-blue-400" /> PROV:
            </label>
            <select
              value={providerFilter}
              onChange={e => handleSelectProvider(e.target.value)}
              className="bg-nexus-900 border border-nexus-700 text-white px-3 py-1.5 rounded-xl font-bold text-xs outline-none focus:border-blue-500 w-full sm:min-w-[200px]"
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
                  showToast(`✓ Cobertura ajustada a ciclo ~${recCov}d`);
                }}
                className="bg-cyan-950/70 border border-cyan-500/40 text-cyan-300 px-2 py-1.5 rounded-xl text-[10px] font-black flex items-center gap-1 shrink-0"
              >
                <Clock className="w-3 h-3" /> ~{currentSupplierCadence.avgGapDays}d
              </button>
            )}
          </div>
        </div>

        <div className="flex-1 flex flex-col lg:flex-row gap-3 sm:gap-5 overflow-visible">
          <div className="flex-1 flex flex-col bg-nexus-900/30 border border-nexus-800 rounded-2xl overflow-hidden min-h-[350px]">

            {/* CONTROLES OPCIÓN 1 */}
            {mode === 'ESTADISTICAS' && (
              <div className="p-3 border-b border-nexus-800 bg-nexus-900/50 space-y-2.5">
                <div className="flex flex-wrap gap-3 items-end">
                  <div>
                    <label className="block text-[9px] font-black text-slate-400 uppercase mb-1">Histórico</label>
                    <div className="flex items-center gap-1">
                      {[30, 60, 90, 120].map(d => (
                        <button
                          key={d}
                          onClick={() => setDaysToAnalyze(d)}
                          className={`px-2 py-1 rounded-lg text-[11px] font-black ${daysToAnalyze === d ? 'bg-blue-600 text-white' : 'bg-nexus-800 text-slate-400'}`}
                        >
                          {d === 120 ? '4M★' : d === 90 ? '3M' : d === 60 ? '2M' : '30D'}
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[9px] font-black text-slate-400 uppercase mb-1">Cobertura (d)</label>
                    <input
                      type="number"
                      min="1"
                      max="90"
                      value={daysToCover}
                      onChange={e => {
                        const v = Math.max(1, Math.min(90, Number(e.target.value) || 1));
                        setDaysToCover(v);
                        persistCurrentSupplierPref(v, leadTimeDays, serviceLevel);
                      }}
                      className="w-16 bg-nexus-800 border border-nexus-700 rounded-lg px-2 py-1 text-white text-center font-black text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] font-black text-slate-400 uppercase mb-1">Entrega (d)</label>
                    <input
                      type="number"
                      min="0"
                      max="15"
                      value={leadTimeDays}
                      onChange={e => {
                        const v = Math.max(0, Math.min(15, Number(e.target.value) || 0));
                        setLeadTimeDays(v);
                        persistCurrentSupplierPref(daysToCover, v, serviceLevel);
                      }}
                      className="w-14 bg-nexus-800 border border-nexus-700 rounded-lg px-2 py-1 text-white text-center font-black text-xs"
                    />
                  </div>
                  <div>
                    <label className="block text-[9px] font-black text-slate-400 uppercase mb-1">Anti-Desabasto</label>
                    <div className="flex items-center gap-1">
                      {(['90', '95', '98'] as ServiceLevel[]).map(sl => (
                        <button
                          key={sl}
                          onClick={() => {
                            setServiceLevel(sl);
                            persistCurrentSupplierPref(daysToCover, leadTimeDays, sl, demandBoostPct);
                          }}
                          className={`px-2 py-1 rounded-lg text-[11px] font-black ${serviceLevel === sl ? 'bg-indigo-600 text-white' : 'bg-nexus-800 text-slate-400'}`}
                        >
                          {sl}%
                        </button>
                      ))}
                    </div>
                  </div>
                  <div>
                    <label className="block text-[9px] font-black text-emerald-400 uppercase mb-1">Si se vende más</label>
                    <div className="flex items-center gap-1">
                      {[0, 10, 20, 35].map(pct => (
                        <button
                          key={pct}
                          onClick={() => {
                            setDemandBoostPct(pct);
                            persistCurrentSupplierPref(daysToCover, leadTimeDays, serviceLevel, pct);
                          }}
                          className={`px-2 py-1 rounded-lg text-[11px] font-black ${demandBoostPct === pct ? 'bg-emerald-600 text-white' : 'bg-nexus-800 text-slate-400'}`}
                        >
                          {pct === 0 ? 'Base' : `+${pct}%`}
                        </button>
                      ))}
                    </div>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-nexus-800/70">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <button onClick={() => { setQuickFilter('TO_ORDER'); setShowAllForSupplier(false); }} className={`px-2 py-1 rounded-lg text-[10px] font-black ${quickFilter === 'TO_ORDER' && !showAllForSupplier ? 'bg-blue-600/30 border border-blue-500/60 text-blue-200' : 'bg-nexus-800 text-slate-400'}`}>
                      A Pedir ({providerForecasts.filter(f => f.calculatedQty > 0).length})
                    </button>
                    <button onClick={() => setQuickFilter('URGENT')} className={`px-2 py-1 rounded-lg text-[10px] font-black flex items-center gap-1 ${quickFilter === 'URGENT' ? 'bg-rose-600/30 border border-rose-500/60 text-rose-200' : 'bg-nexus-800 text-slate-400'}`}>
                      <Flame className="w-3 h-3 text-rose-400" /> Urgentes ({providerKpis.agotados + providerKpis.criticos})
                    </button>
                    <button onClick={() => setQuickFilter('ZERO_SILENT')} className={`px-2 py-1 rounded-lg text-[10px] font-black flex items-center gap-1 ${quickFilter === 'ZERO_SILENT' ? 'bg-amber-600/30 border border-amber-500/60 text-amber-200' : 'bg-nexus-800 text-slate-400'}`}>
                      <AlertTriangle className="w-3 h-3 text-amber-400" /> Faltantes 0 ({providerKpis.zeroSilent})
                    </button>
                    <button onClick={() => { setQuickFilter('ALL'); setShowAllForSupplier(true); }} className={`px-2 py-1 rounded-lg text-[10px] font-black ${quickFilter === 'ALL' && showAllForSupplier ? 'bg-slate-600/40 border border-slate-500 text-white' : 'bg-nexus-800 text-slate-400'}`}>
                      Todos ({providerForecasts.length})
                    </button>
                    <input
                      type="text"
                      value={listSearch}
                      onChange={e => setListSearch(e.target.value)}
                      placeholder="Buscar..."
                      className="bg-nexus-950 border border-nexus-700 rounded-lg px-2.5 py-1 text-xs text-white font-bold outline-none w-32"
                    />
                  </div>
                  <div className="flex items-center gap-2 text-[10px] font-bold text-slate-300 flex-wrap">
                    <label className="flex items-center gap-1 cursor-pointer text-amber-300">
                      <input type="checkbox" checked={rescueZeroStockOutages} onChange={e => setRescueZeroStockOutages(e.target.checked)} className="w-3.5 h-3.5" />
                      Rescatar &gt;30d
                    </label>
                    <label className="flex items-center gap-1 cursor-pointer">
                      <input type="checkbox" checked={deductInTransit} onChange={e => setDeductInTransit(e.target.checked)} className="w-3.5 h-3.5" />
                      Tránsito
                    </label>
                    <label className="flex items-center gap-1 cursor-pointer">
                      <input type="checkbox" checked={includeNegados} onChange={e => setIncludeNegados(e.target.checked)} className="w-3.5 h-3.5" />
                      F4
                    </label>
                    {activeModeEditCount > 0 && (
                      <button onClick={resetManualEditsForMode} className="text-amber-300 bg-amber-950/60 border border-amber-500/40 px-2 py-0.5 rounded-lg flex items-center gap-1 text-[10px] font-black">
                        <RotateCcw className="w-3 h-3" /> Reset
                      </button>
                    )}
                  </div>
                </div>
              </div>
            )}

            {/* MIN/MAX SETTINGS */}
            {mode === 'MINMAX' && (
              <div className="p-3 border-b border-nexus-800 bg-nexus-900/50 text-xs text-slate-300 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="text-amber-500 w-4 h-4 shrink-0" />
                  <span>Repone hasta el Máximo si está bajo el Mínimo.</span>
                </div>
                <div className="flex items-center gap-2 flex-wrap">
                  <button
                    onClick={handleAutoCalibrateMinMax}
                    disabled={isCalibrating}
                    className="bg-amber-600 hover:bg-amber-500 text-white px-2.5 py-1.5 rounded-xl font-black text-[10px] uppercase flex items-center gap-1"
                  >
                    <Sparkles className="w-3.5 h-3.5" /> Calibrar Mín/Máx (4M)
                  </button>
                  <label className="flex items-center gap-1.5 text-xs font-bold cursor-pointer">
                    <input type="checkbox" checked={showAllForSupplier} onChange={e => setShowAllForSupplier(e.target.checked)} className="w-4 h-4" />
                    Todos
                  </label>
                </div>
              </div>
            )}

            {/* MANUAL SEARCH */}
            {mode === 'MANUAL' && (
              <div className="p-3 border-b border-nexus-800 bg-nexus-900/50 relative">
                <div className="relative">
                  <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-slate-400" />
                  <input
                    type="text"
                    placeholder="Buscar producto por nombre o SKU..."
                    value={manualSearch}
                    onChange={e => setManualSearch(e.target.value)}
                    className="w-full bg-nexus-800 border border-nexus-700 rounded-xl pl-9 pr-4 py-2.5 text-white outline-none font-bold text-xs"
                  />
                </div>
                {searchResults.length > 0 && (
                  <div className="absolute top-full left-3 right-3 mt-1 bg-nexus-900 border border-nexus-700 rounded-xl shadow-2xl z-50 overflow-hidden max-h-60 overflow-y-auto">
                    {searchResults.map(p => (
                      <div key={p.id} onClick={() => addToManualCart(p)} className="p-3 border-b border-nexus-800 hover:bg-nexus-800 cursor-pointer flex justify-between items-center">
                        <div>
                          <p className="font-black text-white text-xs uppercase">{p.name}</p>
                          <p className="text-[10px] text-slate-400 font-mono">SKU: {p.sku} | Stock: {p.stock} | Costo: ${(p.cost || 0).toFixed(2)}</p>
                        </div>
                        <Plus className="text-emerald-400 w-5 h-5" />
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* LIST AREA */}
            <div className="flex-1 overflow-y-auto custom-scrollbar p-3 sm:p-4">
              <div className="space-y-3">
                {activeList.map((item) => {
                  const f: ProductForecast | undefined = item.forecast;
                  const riskStyle = f ? getRiskStyle(f.risk) : null;
                  const lineAmount = (item.cost || 0) * (item.orderQty || 0);

                  return (
                    <div key={item.id} className="bg-[#0b1120] border border-nexus-800 p-3.5 rounded-2xl flex flex-col sm:flex-row sm:items-center gap-3 hover:border-nexus-700 transition-all">
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <h4 className="font-black text-white text-xs sm:text-sm uppercase truncate">{item.name}</h4>
                          {mode === 'ESTADISTICAS' && f && riskStyle && (
                            <>
                              <span className={`text-[9px] font-black px-1.5 py-0.5 rounded border ${riskStyle.bg}`}>
                                {riskStyle.label}{isFinite(f.daysOfStock) && f.risk !== 'AGOTADO' ? ` · ${f.daysOfStock.toFixed(1)}d` : ''}
                              </span>
                              <span className="text-[9px] font-black px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-slate-300">
                                {f.abcClass}
                              </span>
                              {f.trend === 'CRECIENDO' && (
                                <span className="text-[9px] font-black text-emerald-400 flex items-center gap-0.5">
                                  <TrendingUp className="w-3 h-3" /> +{Math.round(f.trendPct)}%
                                </span>
                              )}
                              {f.trend === 'BAJANDO' && (
                                <span className="text-[9px] font-black text-slate-400 flex items-center gap-0.5">
                                  <TrendingDown className="w-3 h-3" /> {Math.round(f.trendPct)}%
                                </span>
                              )}
                            </>
                          )}
                        </div>
                        <p className="text-[11px] font-bold text-slate-400 font-mono mt-0.5">
                          SKU: {item.sku} | Costo: ${(item.cost || 0).toFixed(2)} | Stock: <strong className={item.stock <= 0 ? 'text-rose-400' : 'text-white'}>{item.stock}</strong>
                        </p>
                        {mode === 'ESTADISTICAS' && f && (
                          <p className="text-[10px] font-bold text-blue-300 mt-1">
                            {f.prolongedStockoutRescued ? (
                              <span className="text-amber-300">🔄 Faltante {f.daysSinceLastSale}d (Antes {f.inStockMonthlyAvg.toFixed(1)}/mes) · Meta {f.targetStock} pz</span>
                            ) : (
                              <>4M: {f.m1}→{f.m2}→{f.m3}→<strong className="text-white">{f.m4}</strong> ({f.sold120d} pz) · Proy {f.projectedDaily.toFixed(2)}/d · Meta {f.targetStock} (Seg +{Math.ceil(f.safetyStock)})</>
                            )}
                          </p>
                        )}
                        {mode === 'MINMAX' && (
                          <p className="text-[10px] font-bold text-amber-400 mt-1">
                            Mín: {item.min} | Máx: {item.max}
                            {f && f.sold120d > 0 && (
                              <span className={f.minMaxOutdated ? 'text-rose-300 ml-2' : 'text-emerald-300 ml-2'}>
                                (4M Sug: {f.recommendedMin}/{f.recommendedMax})
                              </span>
                            )}
                          </p>
                        )}
                      </div>

                      <div className="flex items-center justify-between sm:justify-end gap-3 shrink-0">
                        <div className="flex items-center gap-1.5">
                          <button
                            onClick={() => updateOrderQty(item.id!, Math.max(0, (item.orderQty || 0) - 1))}
                            className="w-8 h-8 bg-nexus-900 border border-nexus-700 text-white rounded-lg font-black"
                          >
                            -
                          </button>
                          <input
                            type="number"
                            min="0"
                            value={item.orderQty}
                            onChange={(e) => updateOrderQty(item.id!, Number(e.target.value))}
                            className="w-14 bg-nexus-900 border border-blue-500/50 text-white font-black text-center py-1 rounded-lg text-sm"
                          />
                          <button
                            onClick={() => updateOrderQty(item.id!, (item.orderQty || 0) + 1)}
                            className="w-8 h-8 bg-nexus-900 border border-nexus-700 text-white rounded-lg font-black"
                          >
                            +
                          </button>
                        </div>

                        <div className="text-right min-w-[78px]">
                          <p className={`text-sm font-black font-mono ${lineAmount > 0 ? 'text-emerald-400' : 'text-slate-600'}`}>
                            ${lineAmount.toFixed(2)}
                          </p>
                        </div>

                        {mode === 'MANUAL' && (
                          <button onClick={() => removeManualItem(item.id!)} className="text-slate-500 hover:text-red-500 p-1">
                            <Trash2 className="w-4 h-4" />
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}

                {activeList.length === 0 && (
                  <div className="py-12 text-center opacity-70">
                    <Truck className="w-12 h-12 mx-auto mb-3 text-blue-500" />
                    <p className="font-black text-sm uppercase text-slate-300">Sin productos en esta vista</p>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* PANEL RESUMEN */}
          <div className="w-full lg:w-72 flex flex-col gap-4 shrink-0">
            <div className="bg-nexus-900/30 border border-nexus-800 rounded-2xl p-4 shadow-xl">
              <h3 className="font-black text-slate-400 uppercase tracking-widest text-[10px] mb-1">INVERSIÓN ESTIMADA</h3>
              <div className="text-2xl sm:text-3xl font-black text-blue-400 font-mono">
                ${totalCost.toFixed(2)}
              </div>
              <div className="flex justify-between text-xs font-bold text-slate-400 border-t border-nexus-800/80 pt-2.5 mt-2.5">
                <span>Partidas a pedir:</span>
                <span className="text-white font-black">{itemsToOrder.length}</span>
              </div>
              <div className="flex justify-between text-xs font-bold text-slate-400 mt-1">
                <span>Total de Piezas:</span>
                <span className="text-emerald-400 font-black">{totalPieces} pzas</span>
              </div>
              {mode !== 'MANUAL' && (
                <div className="grid grid-cols-3 gap-1.5 mt-3 pt-3 border-t border-nexus-800/80 text-center">
                  <div className="bg-rose-950/40 border border-rose-500/30 rounded-lg py-1.5">
                    <p className="text-sm font-black text-rose-400">{providerKpis.agotados}</p>
                    <p className="text-[8px] font-black text-rose-300 uppercase">Agot.</p>
                  </div>
                  <div className="bg-orange-950/40 border border-orange-500/30 rounded-lg py-1.5">
                    <p className="text-sm font-black text-orange-400">{providerKpis.criticos}</p>
                    <p className="text-[8px] font-black text-orange-300 uppercase">Crít.</p>
                  </div>
                  <div className="bg-blue-950/40 border border-blue-500/30 rounded-lg py-1.5">
                    <p className="text-sm font-black text-blue-400">{providerKpis.reponer}</p>
                    <p className="text-[8px] font-black text-blue-300 uppercase">Rep.</p>
                  </div>
                </div>
              )}
            </div>

            {mode === 'ESTADISTICAS' && (
              <div className="bg-nexus-900/40 border border-emerald-500/30 rounded-2xl p-3 space-y-1.5">
                <p className="text-[10px] font-black text-emerald-300 uppercase flex items-center gap-1">
                  <TrendingUp className="w-3.5 h-3.5" /> Escenarios si se vende más
                </p>
                {demandScenarios.map(sc => (
                  <button
                    key={sc.boostPct}
                    onClick={() => {
                      setDemandBoostPct(sc.boostPct);
                      persistCurrentSupplierPref(daysToCover, leadTimeDays, serviceLevel, sc.boostPct);
                    }}
                    className={`w-full text-left px-2.5 py-1.5 rounded-xl border text-[11px] flex justify-between items-center ${
                      demandBoostPct === sc.boostPct
                        ? 'bg-emerald-600/20 border-emerald-500 text-white'
                        : 'bg-nexus-950/60 border-nexus-800 text-slate-300'
                    }`}
                  >
                    <span className="font-black">{sc.label}</span>
                    <span className="font-mono font-black text-emerald-400">${sc.totalInvestment.toFixed(0)}</span>
                  </button>
                ))}
              </div>
            )}

            <div className="bg-nexus-900/30 border border-nexus-800 rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center gap-2 text-blue-300 text-xs font-black">
                <ShieldCheck className="w-4 h-4" /> MOTOR ANTI-DESABASTO 4M
              </div>
              <button onClick={() => setShowSupplierOverviewModal(true)} className="w-full bg-indigo-600/20 text-indigo-300 border border-indigo-500/40 py-2.5 rounded-xl font-black text-xs uppercase flex items-center justify-center gap-2">
                <Building2 className="w-4 h-4" /> RESUMEN PROVEEDORES
              </button>
              <button onClick={handleExportExcel} className="w-full bg-[#25D366] text-white py-2.5 rounded-xl font-black text-xs uppercase flex items-center justify-center gap-2">
                <FileSpreadsheet className="w-4 h-4" /> EXCEL
              </button>
              <button onClick={sendWhatsapp} className="w-full bg-nexus-800 text-[#25D366] border border-[#25D366]/30 py-2.5 rounded-xl font-black text-xs uppercase flex items-center justify-center gap-2">
                <MessageCircle className="w-4 h-4" /> WHATSAPP
              </button>
              <button onClick={generateOrder} className="w-full bg-blue-600 text-white py-3 rounded-xl font-black text-xs uppercase flex items-center justify-center gap-2">
                <ShoppingCart className="w-4 h-4" /> GUARDAR EN COMPRAS
              </button>
            </div>
          </div>
        </div>
      </div>

      {/* MODAL PROVEEDORES */}
      {showSupplierOverviewModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-3">
          <div className="bg-[#0b1120] border border-nexus-700 w-full max-w-4xl rounded-2xl overflow-hidden shadow-2xl flex flex-col max-h-[85vh]">
            <div className="p-4 bg-nexus-900/90 border-b border-nexus-800 flex justify-between items-center">
              <h3 className="font-black text-sm sm:text-lg text-white uppercase">Resumen Anti-Desabasto por Proveedor (4M)</h3>
              <button onClick={() => setShowSupplierOverviewModal(false)} className="text-slate-400 hover:text-white p-1.5">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="flex-1 overflow-y-auto p-3 space-y-2">
              {supplierSummaries.map(sup => (
                <div key={sup.supplier} className="bg-nexus-900/50 border border-nexus-800 rounded-xl p-3 flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-black text-white uppercase">{sup.supplier}</p>
                    <p className="text-[10px] text-slate-400 font-bold">
                      {sup.agotadosCount} agot. · {sup.criticosCount} crít. · {sup.itemsToOrderCount} part ({sup.totalPieces} pz) · <span className="text-emerald-400">${sup.estimatedInvestment.toFixed(2)}</span>
                    </p>
                  </div>
                  <button
                    onClick={() => {
                      handleSelectProvider(sup.supplier);
                      setMode('ESTADISTICAS');
                      setQuickFilter('TO_ORDER');
                      setShowAllForSupplier(false);
                      setShowSupplierOverviewModal(false);
                    }}
                    className="bg-blue-600 text-white px-3 py-1.5 rounded-lg text-[11px] font-black uppercase"
                  >
                    Abrir Pedido
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* MODAL ÓRDENES GUARDADAS */}
      {showSavedOrdersModal && (
        <div className="fixed inset-0 bg-black/80 backdrop-blur-sm z-50 flex items-center justify-center p-4">
          <div className="bg-[#0b1120] border border-nexus-700 w-full max-w-4xl rounded-3xl overflow-hidden shadow-2xl flex flex-col max-h-[85vh]">
            <div className="p-5 bg-nexus-900/90 border-b border-nexus-800 flex justify-between items-center">
              <h3 className="font-black text-lg text-white uppercase">Órdenes de Compra Guardadas</h3>
              <button onClick={() => setShowSavedOrdersModal(false)} className="text-slate-400 hover:text-white p-2">
                <X className="w-6 h-6" />
              </button>
            </div>
            <div className="p-4 bg-nexus-900/50 border-b border-nexus-800 flex flex-col sm:flex-row gap-3 justify-between">
              <div className="flex bg-nexus-950 p-1 rounded-xl border border-nexus-800">
                <button onClick={() => setOrdersTab('PENDIENTES')} className={`px-3 py-1.5 rounded-lg text-xs font-black ${ordersTab === 'PENDIENTES' ? 'bg-blue-600 text-white' : 'text-slate-400'}`}>
                  PENDIENTES ({pendingOrders.length})
                </button>
                <button onClick={() => setOrdersTab('RECIBIDAS')} className={`px-3 py-1.5 rounded-lg text-xs font-black ${ordersTab === 'RECIBIDAS' ? 'bg-emerald-600 text-white' : 'text-slate-400'}`}>
                  RECIBIDAS ({receivedOrders.length})
                </button>
              </div>
              <input
                type="text"
                value={savedOrdersSearch}
                onChange={e => setSavedOrdersSearch(e.target.value)}
                placeholder="Buscar folio o proveedor..."
                className="bg-[#0b1120] border border-nexus-700 text-white px-3 py-1.5 rounded-xl text-xs font-bold outline-none"
              />
            </div>
            <div className="flex-1 overflow-y-auto p-4 space-y-2">
              {filteredSavedOrders.length === 0 ? (
                <div className="py-12 text-center text-slate-500 font-bold text-sm">Sin órdenes registradas.</div>
              ) : (
                filteredSavedOrders.map(ord => {
                  const pieces = (ord.items || []).reduce((s: number, i: any) => s + (i.qty || 0), 0);
                  return (
                    <div key={ord.id || ord.folio} className="bg-nexus-900/50 border border-nexus-800 rounded-xl p-3 flex flex-wrap justify-between items-center gap-2">
                      <div>
                        <p className="font-mono font-bold text-blue-400 text-xs">{ord.folio} · <span className="text-white">{ord.provider}</span></p>
                        <p className="text-[11px] text-slate-400">{new Date(ord.date).toLocaleDateString('es-MX')} · {(ord.items || []).length} part / {pieces} pzs · <strong className="text-emerald-400">${(ord.total || 0).toFixed(2)}</strong></p>
                      </div>
                      <div className="flex items-center gap-2">
                        <button onClick={() => handleLoadSavedOrder(ord)} className="bg-blue-900/40 text-blue-300 border border-blue-700/50 px-2.5 py-1 rounded-lg text-xs font-bold flex items-center gap-1">
                          <Edit3 className="w-3.5 h-3.5" /> Editar
                        </button>
                        {ordersTab === 'PENDIENTES' && (
                          <>
                            <button onClick={() => handleTransferToEntradas(ord)} className="bg-emerald-900/40 text-emerald-300 border border-emerald-700/50 px-2.5 py-1 rounded-lg text-xs font-bold">
                              Entradas
                            </button>
                            <button onClick={() => ord.id && handleMarkAsReceived(ord.id)} className="bg-purple-900/40 text-purple-300 border border-purple-700/50 px-2 py-1 rounded-lg text-xs font-bold">
                              ✓
                            </button>
                          </>
                        )}
                        <button onClick={() => ord.id && handleDeleteSavedOrder(ord.id)} className="p-1 text-red-400">
                          <Trash2 className="w-4 h-4" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

    </div>
  );
}
