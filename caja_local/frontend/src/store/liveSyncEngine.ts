import { create } from 'zustand';
import { db } from './database';
import { useSettings } from './useSettings';
import {
  getSyncServerBaseUrl,
  getOwnLocalNetworkInfo,
  isPingFromSelf,
  autoDiscoverMasterServer,
  flushOfflineSyncQueue,
  getPendingOfflineOperationsCount,
} from './syncClient';
import { productIndex } from './productIndex';

export interface LiveSyncState {
  isOnline: boolean;
  serverUrl: string;
  lastSyncTime: number;
  pendingOfflineCount: number;
  lastMessage: string;
  setOnline: (online: boolean, msg?: string, url?: string) => void;
  setPendingCount: (count: number) => void;
}

export const useLiveSyncStore = create<LiveSyncState>((set) => ({
  isOnline: false,
  serverUrl: '',
  lastSyncTime: 0,
  pendingOfflineCount: 0,
  lastMessage: 'Inicializando red...',
  setOnline: (online, msg, url) =>
    set((state) => ({
      isOnline: online,
      serverUrl: url !== undefined ? url : state.serverUrl,
      lastMessage: msg !== undefined ? msg : online ? 'Servidor 3008 Activo' : 'Modo Local',
      lastSyncTime: online ? Date.now() : state.lastSyncTime,
    })),
  setPendingCount: (count) => set({ pendingOfflineCount: count }),
}));

let syncIntervalTimer: any = null;
let isSyncing = false;
let consecutiveFailures = 0;
let lastDiscoveryAttempt = 0;
let lastReconcileTs = 0;
let cachedSelfIps: Set<string> | null = null;

export function getLastPcSyncEventId(): number {
  try {
    const val = localStorage.getItem('nexus_pc_last_sync_event_id');
    return val ? parseInt(val, 10) || 0 : 0;
  } catch {
    return 0;
  }
}

function setLastPcSyncEventId(id: number) {
  try {
    localStorage.setItem('nexus_pc_last_sync_event_id', String(id));
  } catch {}
}

function extractDayKey(rawDate: any): string {
  const s = String(rawDate || '').trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
  const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
  return s.slice(0, 10);
}

async function findLocalProduct(item: any) {
  if (!item) return null;
  const rawSku = String(item.sku || item.barcode || item.cod || item.code || '').trim();
  if (rawSku) {
    const exact = await db.products.where('sku').equals(rawSku).first();
    if (exact) return exact;

    const lower = rawSku.toLowerCase();
    const byAlt = await db.products
      .filter((p) => {
        if (String(p.sku || '').trim().toLowerCase() === lower) return true;
        if (p.barcode2) {
          const b2 = String(p.barcode2).toLowerCase().split(/[,|;]+/).map((s) => s.trim());
          if (b2.includes(lower)) return true;
        }
        if (p.barcode3) {
          const b3 = String(p.barcode3).toLowerCase().split(/[,|;]+/).map((s) => s.trim());
          if (b3.includes(lower)) return true;
        }
        return false;
      })
      .first();
    if (byAlt) return byAlt;
  }

  if (item.id !== undefined && item.id !== null) {
    const numId = Number(item.id);
    if (!isNaN(numId) && numId > 0) {
      const byId = await db.products.get(numId);
      if (byId) return byId;
    }
  }

  const nameLower = String(item.name || item.productName || '').trim().toLowerCase();
  if (nameLower) {
    const byName = await db.products
      .filter((p) => Boolean(p.name && p.name.trim().toLowerCase() === nameLower))
      .first();
    if (byName) return byName;
  }
  return null;
}

async function hasKardexEntryAlready(params: {
  syncUid?: string;
  folio?: string;
  sku?: string;
  tipo?: string;
  caja?: string;
  dayKey?: string;
}): Promise<boolean> {
  const skuUp = String(params.sku || '').trim().toUpperCase();
  const tipoUp = String(params.tipo || '').trim().toUpperCase();

  if (params.syncUid) {
    const byUid = await db.kardex
      .where('syncUid')
      .equals(String(params.syncUid))
      .filter(
        (k) =>
          (!skuUp || String(k.sku || '').trim().toUpperCase() === skuUp) &&
          (!tipoUp || String(k.tipo || '').trim().toUpperCase() === tipoUp)
      )
      .first();
    if (byUid) return true;
  }

  if (params.folio) {
    const normFol = String(params.folio).trim().replace(/^VTA-/i, '').toUpperCase();
    const candidates = Array.from(new Set([String(params.folio).trim(), normFol, `VTA-${normFol}`]));
    const cajaUp = String(params.caja || '').trim().toUpperCase();
    const matches = await db.kardex.where('folio').anyOf(candidates).toArray();
    return matches.some((k) => {
      if (skuUp && String(k.sku || '').trim().toUpperCase() !== skuUp) return false;
      if (tipoUp && String(k.tipo || '').trim().toUpperCase() !== tipoUp) return false;
      if (cajaUp && k.caja && String(k.caja).trim().toUpperCase() !== cajaUp) return false;
      if (params.dayKey) {
        const kDay = extractDayKey(k.fecha);
        if (kDay && kDay !== params.dayKey) return false;
      }
      return true;
    });
  }

  return false;
}

/**
 * Reconcilia en segundo plano en la Caja 1 Principal todo el historial remoto (ventas, kárdex y compras
 * de Celular y Cajas 2 a 10) almacenado en nexus_master_db.json que aún no exista en el Dexie de Caja 1.
 */
export async function reconcileRemoteHistoryIntoPrincipal(): Promise<boolean> {
  const { rolCaja } = useSettings.getState();
  if (rolCaja !== 'PRINCIPAL') return false;

  try {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 6000);
    const res = await fetch('http://127.0.0.1:3008/api/get-remote-history', {
      signal: ctrl.signal,
      cache: 'no-store',
    });
    clearTimeout(timer);
    if (!res.ok) return false;

    const data = await res.json().catch(() => null);
    if (!data || !data.success) return false;

    let inventoryChanged = false;

    // 1. Reconciliar tickets remotos (Celular + Cajas 2 a 10)
    const remoteTickets: any[] = Array.isArray(data.tickets) ? data.tickets : [];
    for (const tk of remoteTickets) {
      if (!tk) continue;
      const dayKey = extractDayKey(tk.date || tk.fecha);
      const tkId = tk.id ? String(tk.id) : `${tk.caja || 'REMOTO'}_${tk.folio}_${dayKey}`;

      let exists = await db.tickets.get(tkId);
      if (!exists && !tk.id && tk.folio) {
        exists = await db.tickets
          .where('folio')
          .equals(tk.folio)
          .filter((x) => String(x.caja || '') === String(tk.caja || '') && extractDayKey(x.date) === dayKey)
          .first();
      }

      if (!exists) {
        await db.tickets.put({
          ...tk,
          id: tkId,
          date: tk.date || tk.fecha || new Date().toISOString(),
          paymentMethod: tk.paymentMethod || tk.metodoPago || 'EFECTIVO',
          clientName: tk.clientName || tk.cliente || 'PUBLICO GENERAL',
          caja: tk.caja || tk.origen || 'CAJA REMOTA',
          synced: true,
        });

        // Si es un ticket nuevo de diciembre en adelante que aún no había descontado en el Dexie de Caja 1, alinear su stock
        const items = Array.isArray(tk.items) ? tk.items : [];
        for (const it of items) {
          const prod = await findLocalProduct(it);
          if (prod && prod.id && it.resultingStock !== undefined && dayKey >= '2026-12-10') {
            await db.products.update(prod.id, { stock: Number(it.resultingStock) });
            inventoryChanged = true;
          }
        }
      }
    }

    // 2. Reconciliar movimientos de Kárdex remotos (Ventas, Entradas, Mermas, Devoluciones, Auditorías de Cajas 2-10 y Celular)
    const remoteKardex: any[] = Array.isArray(data.kardex) ? data.kardex : [];
    for (const rk of remoteKardex) {
      if (!rk || !rk.sku) continue;
      const dayKey = extractDayKey(rk.fecha);
      const exists = await hasKardexEntryAlready({
        syncUid: rk.syncUid,
        folio: rk.folio,
        sku: rk.sku,
        tipo: rk.tipo,
        caja: rk.caja,
        dayKey,
      });
      if (!exists) {
        const { id: _dropRemoteId, ...cleanKardex } = rk;
        await db.kardex.add({
          ...cleanKardex,
          total: Number(cleanKardex.total) || 0,
          cantidad: Number(cleanKardex.cantidad) || 0,
        });
      }
    }

    // 3. Reconciliar Compras remotas
    const remoteCompras: any[] = Array.isArray(data.compras) ? data.compras : [];
    for (const rc of remoteCompras) {
      if (!rc || !rc.folio) continue;
      const exists = await db.compras.where('folio').equals(String(rc.folio)).first();
      if (!exists) {
        const { id: _dropId, ...cleanCompra } = rc;
        await db.compras.add({
          ...cleanCompra,
          subtotal: Number(cleanCompra.subtotal || cleanCompra.total) || 0,
          total: Number(cleanCompra.total) || 0,
        });
      }
    }

    if (inventoryChanged) {
      productIndex.init().catch(console.warn);
    }
    return true;
  } catch {
    return false;
  }
}

/** Ejecuta un ciclo unificado de sincronización en la PC (Principal o Satélite 2-10) */
export async function runPcSyncCycle(): Promise<void> {
  if (isSyncing) return;
  isSyncing = true;

  try {
    let baseUrl = getSyncServerBaseUrl();
    const { cajaNombre, rolCaja, servidorIp } = useSettings.getState();
    const currentCajaName = cajaNombre || (rolCaja === 'PRINCIPAL' ? 'CAJA 1 - PRINCIPAL' : 'CAJA SECUNDARIA');

    if (rolCaja === 'SECUNDARIA') {
      const pendingBefore = await getPendingOfflineOperationsCount();
      useLiveSyncStore.getState().setPendingCount(pendingBefore);
      if (!cachedSelfIps) {
        try {
          const info = await getOwnLocalNetworkInfo();
          cachedSelfIps = info.selfIps;
        } catch {}
      }
    }

    // 1. PING DE SALUD AL SERVIDOR MAESTRO (PUERTO 3008)
    const pingController = new AbortController();
    const pingTimer = setTimeout(() => pingController.abort(), 2200);
    let pingOk = false;
    let pingData: any = {};
    let latestServerEventId = 0;
    let pointedToEmptySelf = false;

    try {
      const pingRes = await fetch(`${baseUrl}/api/ping`, { signal: pingController.signal, cache: 'no-store' });
      clearTimeout(pingTimer);
      if (pingRes.ok) {
        pingData = await pingRes.json().catch(() => ({}));
        const hasMasterData = Boolean(pingData.hasMasterData || (Number(pingData.productsCount) || 0) > 0);
        const hitSelf = rolCaja === 'SECUNDARIA' && cachedSelfIps && isPingFromSelf(pingData, cachedSelfIps, baseUrl);
        if (hitSelf && !hasMasterData) {
          pointedToEmptySelf = true;
        } else {
          pingOk = true;
          consecutiveFailures = 0;
          latestServerEventId = Number(pingData.latestEventId) || 0;
          if (rolCaja === 'SECUNDARIA' && pingData.hostname) {
            try {
              localStorage.setItem('nexus_servidorHostname', pingData.hostname);
            } catch {}
          }
        }
      }
    } catch {
      clearTimeout(pingTimer);
    }

    // Si falló la conexión en una Caja 2-10, buscar automáticamente la nueva IP de Caja 1 al instante
    if (!pingOk) {
      consecutiveFailures++;
      const now = Date.now();
      const shouldAutoDiscover =
        rolCaja === 'SECUNDARIA' &&
        (pointedToEmptySelf || consecutiveFailures >= 1 || !servidorIp || servidorIp.startsWith('127.0.0.1')) &&
        now - lastDiscoveryAttempt > 6000;

      if (shouldAutoDiscover) {
        lastDiscoveryAttempt = now;
        useLiveSyncStore.getState().setOnline(false, 'Buscando nueva IP de Caja 1 en automático...');
        const discovered = await autoDiscoverMasterServer(true);
        if (discovered.found && discovered.hostPort) {
          baseUrl = getSyncServerBaseUrl();
          const verifyRes = await fetch(`${baseUrl}/api/ping`, { cache: 'no-store' }).catch(() => null);
          if (verifyRes && verifyRes.ok) {
            pingData = await verifyRes.json().catch(() => ({}));
            latestServerEventId = Number(pingData.latestEventId) || 0;
          }
          pingOk = true;
          consecutiveFailures = 0;
          useLiveSyncStore.getState().setOnline(
            true,
            `IP Caja 1 detectada auto -> ${discovered.hostPort}`,
            discovered.hostPort
          );
        }
      }

      if (!pingOk) {
        useLiveSyncStore.getState().setOnline(
          false,
          `Servidor ${baseUrl.replace(/^https?:\/\//, '')} sin respuesta`,
          baseUrl.replace(/^https?:\/\//, '')
        );
        return;
      }
    } else {
      useLiveSyncStore.getState().setOnline(
        true,
        `Enlace red multi-caja activo (:3008)`,
        baseUrl.replace(/^https?:\/\//, '')
      );
    }

    // 2. EN CAJAS SATÉLITES (2 A 10): VACIAR TODA LA COLA OFFLINE ACUMULADA (VENTAS, MERMAS, ENTRADAS, DEVOLUCIONES, AUDITORÍAS)
    if (rolCaja === 'SECUNDARIA') {
      const { remainingCount } = await flushOfflineSyncQueue();
      useLiveSyncStore.getState().setPendingCount(remainingCount);
    }

    // 3. VALIDACIÓN DE EPOCH / CURSOR DE EVENTOS (RESISTENTE A APAGONES Y REINICIOS DEL SERVIDOR)
    let lastId = getLastPcSyncEventId();
    const serverEpoch = pingData.serverEpoch ? String(pingData.serverEpoch) : '';
    const savedEpoch = localStorage.getItem('nexus_pc_sync_epoch') || '';

    if ((serverEpoch && savedEpoch && serverEpoch !== savedEpoch) || (latestServerEventId >= 0 && lastId > latestServerEventId)) {
      console.log(`🔄 [LIVE SYNC PC] Reinicio o cambio de epoch detectado (${lastId} -> 0). Re-alineando eventos...`);
      lastId = 0;
      setLastPcSyncEventId(0);
    }
    if (serverEpoch) {
      try {
        localStorage.setItem('nexus_pc_sync_epoch', serverEpoch);
      } catch {}
    }

    // 4. RECIBIR EVENTOS DE VENTAS Y MOVIMIENTOS DE CELULAR Y CAJAS 1 A 10
    const eventsUrl = `${baseUrl}/api/get-pending-mobile-sync?since=${lastId}&excludeCaja=${encodeURIComponent(currentCajaName)}`;
    const evtController = new AbortController();
    const evtTimer = setTimeout(() => evtController.abort(), 4500);

    let rawData: any = null;
    try {
      const evtRes = await fetch(eventsUrl, { signal: evtController.signal, cache: 'no-store' });
      clearTimeout(evtTimer);
      if (evtRes.ok) {
        rawData = await evtRes.json();
      }
    } catch {
      clearTimeout(evtTimer);
    }

    if (rawData) {
      const eventList: any[] = Array.isArray(rawData) ? rawData : rawData.events || [];
      let inventoryChanged = false;

      for (const evt of eventList) {
        if (!evt || !evt.type) continue;
        const sourceCaja = evt.sourceCaja || evt.payload?.caja || 'CAJA REMOTA';

        // ------------------------------------------------------------
        // A) VENTA POS (DESDE CELULAR O CAJAS 2 A 10)
        // ------------------------------------------------------------
        if (evt.type === 'SALE' && evt.payload) {
          const sale = evt.payload;
          const items = Array.isArray(sale.items)
            ? sale.items
            : typeof sale.items === 'string'
              ? JSON.parse(sale.items)
              : sale.cart || [];
          const rawFolio = String(sale.folio || evt.folio || `MOV-${Date.now().toString().slice(-6)}`);
          const kardexFolio = rawFolio.startsWith('VTA-') ? rawFolio : `VTA-${rawFolio}`;
          const dayKey = extractDayKey(sale.date);
          const syncUid = String(sale.syncUid || sale.eventUid || sale.id || `${sourceCaja}_${rawFolio}_${dayKey}`);
          const ticketId = sale.id ? String(sale.id) : syncUid;
          const saleUsuario = sale.cajero || sale.usuario || 'CAJERO';

          // Verificar idempotencia ANTES de tocar el stock
          const existingTicket = await db.tickets.get(ticketId);
          const alreadyProcessed =
            Boolean(existingTicket) ||
            (await hasKardexEntryAlready({ syncUid, folio: kardexFolio, caja: sourceCaja, dayKey }));

          if (!alreadyProcessed) {
            // Aplicar auto-conversión Caja Padre -> Hijo si ocurrió en la terminal remota
            const parentConvs = Array.isArray(sale.parentConversions) ? sale.parentConversions : [];
            for (const conv of parentConvs) {
              const pProd = await findLocalProduct({ sku: conv.parentSku, name: conv.parentName });
              const boxesBroken = Number(conv.boxesBroken) || 0;
              const addedPieces = Number(conv.addedPieces) || 0;
              if (pProd && pProd.id && boxesBroken > 0) {
                const pOld = Number(pProd.stock) || 0;
                const pNew = pOld - boxesBroken;
                await db.products.update(pProd.id, { stock: pNew });
                inventoryChanged = true;

                if (rolCaja === 'PRINCIPAL') {
                  await db.kardex.add({
                    syncUid: `${syncUid}_CONV_OUT`,
                    fecha: sale.date || new Date().toISOString(),
                    tipo: 'SALIDA',
                    sku: pProd.sku,
                    productName: pProd.name,
                    cantidad: boxesBroken,
                    costo: pProd.cost || 0,
                    costoUnitario: pProd.cost || 0,
                    precio: pProd.price || 0,
                    precioVenta: pProd.price || 0,
                    total: (pProd.cost || 0) * boxesBroken,
                    folio: `AUTO-CONV-${rawFolio}`,
                    proveedor: `AUTO-CONVERSIÓN → ${conv.childName || ''}`,
                    usuario: saleUsuario,
                    caja: sourceCaja,
                    stockAnterior: pOld,
                    stockNuevo: pNew,
                    detalles: `Se abrieron ${boxesBroken} caja(s) para ${conv.childName || ''} en ${sourceCaja}`,
                  });
                }
              }

              if (rolCaja === 'PRINCIPAL' && addedPieces > 0) {
                const cProd = await findLocalProduct({ sku: conv.childSku, name: conv.childName });
                if (cProd && cProd.id) {
                  const cOld = Number(cProd.stock) || 0;
                  await db.kardex.add({
                    syncUid: `${syncUid}_CONV_IN`,
                    fecha: sale.date || new Date().toISOString(),
                    tipo: 'ENTRADA',
                    sku: cProd.sku,
                    productName: cProd.name,
                    cantidad: addedPieces,
                    costo: cProd.cost || 0,
                    costoUnitario: cProd.cost || 0,
                    precio: cProd.price || 0,
                    precioVenta: cProd.price || 0,
                    total: (cProd.cost || 0) * addedPieces,
                    folio: `AUTO-CONV-${rawFolio}`,
                    proveedor: `AUTO-CONVERSIÓN (${conv.parentName || ''})`,
                    usuario: saleUsuario,
                    caja: sourceCaja,
                    stockAnterior: cOld,
                    stockNuevo: cOld + addedPieces,
                    detalles: `Conversión desde caja padre en ${sourceCaja}`,
                  });
                }
              }
            }

            // Descontar stock de cada artículo vendido y registrar en el Kárdex Central de Caja 1
            for (const item of items) {
              if (Number(item.id) < 0) continue; // Recargas / servicios virtuales
              const prod = await findLocalProduct(item);
              const qty = Number(item.cartQty || item.qty || item.cantidad || 1);
              const price = Number(item.price || (prod ? prod.price : 0));
              const cost = Number(item.cost !== undefined ? item.cost : prod ? prod.cost : 0);
              const lineTot = Number(item.lineTotal !== undefined ? item.lineTotal : item.total !== undefined ? item.total : price * qty);
              const oldStock = prod ? Number(prod.stock) || 0 : Number(item.oldStock) || 0;
              const targetStock =
                item.resultingStock !== undefined ? Number(item.resultingStock) : oldStock - qty;

              if (prod && prod.id) {
                await db.products.update(prod.id, { stock: targetStock });
                inventoryChanged = true;
              }

              if (rolCaja === 'PRINCIPAL') {
                await db.kardex.add({
                  syncUid,
                  fecha: sale.date || new Date().toISOString(),
                  sku: prod ? prod.sku : String(item.sku || item.barcode || 'N/A'),
                  productName: prod ? prod.name : String(item.name || 'PRODUCTO REMOTO'),
                  tipo: 'SALIDA',
                  detalles: `VENTA EN ${sourceCaja} (FOLIO #${rawFolio})`,
                  cantidad: qty,
                  folio: kardexFolio,
                  usuario: saleUsuario,
                  caja: sourceCaja,
                  stockAnterior: item.oldStock !== undefined ? Number(item.oldStock) : targetStock + qty,
                  stockNuevo: targetStock,
                  costo: cost,
                  costoUnitario: cost,
                  precio: price,
                  precioVenta: price,
                  total: lineTot,
                  proveedor: String(
                    prod
                      ? (prod as any).supplier || (prod as any).proveedor || prod.supplier_id || 'VENTA POS'
                      : item.supplier || 'VENTA POS'
                  ),
                });
              }
            }

            if (rolCaja === 'PRINCIPAL') {
              await db.tickets.put({
                ...sale,
                id: ticketId,
                syncUid,
                folio: rawFolio,
                date: sale.date || new Date().toISOString(),
                items,
                caja: sourceCaja,
                cajero: saleUsuario,
                synced: true,
              });
            }
          }
        }

        // ------------------------------------------------------------
        // B) MOVIMIENTOS DE INVENTARIO (ENTRADAS, COMPRAS, MERMAS, DEVOLUCIONES A PROVEEDOR, AJUSTES)
        // ------------------------------------------------------------
        else if (evt.type === 'MOVEMENT' && evt.payload) {
          const mov = evt.payload;
          const items = Array.isArray(mov.items) ? mov.items : [];
          const movFolio = String(mov.folio || evt.folio || `MOV-${Date.now().toString().slice(-6)}`);
          const tipo = String(mov.tipo || 'ENTRADA').toUpperCase();
          const usuario = mov.usuario || mov.user || 'ADMINISTRADOR';
          const proveedor = mov.proveedor || mov.provider || 'PROVEEDOR GENERAL';
          const movDate = mov.date || new Date().toISOString();
          const dayKey = extractDayKey(movDate);
          const syncUid = String(mov.syncUid || mov.eventUid || `${sourceCaja}_${movFolio}`);

          const alreadyInKardex =
            rolCaja === 'PRINCIPAL'
              ? await hasKardexEntryAlready({ syncUid, folio: movFolio, caja: sourceCaja, dayKey })
              : false;

          for (const item of items) {
            let prod = await findLocalProduct(item);
            const qty = Number(item.qty !== undefined ? item.qty : item.entradaQty !== undefined ? item.entradaQty : item.cantidad || 1);
            const cost = Number(item.cost !== undefined ? item.cost : prod ? prod.cost : 0);
            const price = Number(item.price !== undefined ? item.price : prod ? prod.price : 0);
            const oldStock = item.oldStock !== undefined ? Number(item.oldStock) : prod ? Number(prod.stock) || 0 : 0;
            const isSubtract = tipo === 'MERMA' || tipo === 'DEVOLUCION' || tipo === 'SALIDA' || tipo === 'BAJA_PRODUCTO';
            const targetStock =
              item.resultingStock !== undefined
                ? Number(item.resultingStock)
                : item.newStock !== undefined
                  ? Number(item.newStock)
                  : oldStock + (isSubtract ? -qty : qty);

            if (prod && prod.id) {
              await db.products.update(prod.id, {
                ...(item.fullProduct ? { ...item.fullProduct, id: prod.id } : {}),
                stock: targetStock,
                cost: cost > 0 ? cost : prod.cost,
                price: price > 0 ? price : prod.price,
              });
              inventoryChanged = true;
            } else if (item.sku || item.fullProduct) {
              const base = item.fullProduct || {};
              await db.products.add({
                ...base,
                sku: String(item.sku || base.sku || `SKU-${Date.now().toString().slice(-6)}`),
                name: String(item.name || base.name || 'PRODUCTO NUEVO'),
                category: String(base.category || 'General'),
                price,
                cost,
                stock: targetStock,
                supplier_id: String(base.supplier_id || proveedor),
                status: 'ACTIVO',
              });
              inventoryChanged = true;
            }

            if (rolCaja === 'PRINCIPAL' && !alreadyInKardex) {
              const kardexTipo =
                tipo === 'CORRECCION_STOCK'
                  ? targetStock - oldStock >= 0
                    ? 'ENTRADA'
                    : 'MERMA'
                  : tipo === 'ALTA_PRODUCTO'
                    ? 'ENTRADA'
                    : tipo;
              const actualQty = item.newStock !== undefined ? Math.abs(targetStock - oldStock) : qty;

              await db.kardex.add({
                syncUid,
                fecha: movDate,
                tipo: kardexTipo,
                sku: String(item.sku || prod?.sku || 'N/A'),
                productName: String(item.name || prod?.name || 'PRODUCTO'),
                cantidad: actualQty,
                costo: cost,
                costoUnitario: cost,
                precio: price,
                precioVenta: price,
                total: (cost > 0 ? cost : price) * actualQty,
                folio: movFolio,
                proveedor,
                usuario,
                caja: sourceCaja,
                stockAnterior: oldStock,
                stockNuevo: targetStock,
                detalles: mov.detalles || `${kardexTipo} realizada en ${sourceCaja} (Folio #${movFolio})`,
              });
            }
          }

          if (rolCaja === 'PRINCIPAL' && tipo === 'ENTRADA' && !mov.skipCompraRecord) {
            const existingCompra = await db.compras.where('folio').equals(movFolio).first();
            if (!existingCompra) {
              const tot =
                Number(mov.total) ||
                items.reduce(
                  (acc: number, it: any) =>
                    acc + (Number(it.cost) || Number(it.price) || 0) * (Number(it.qty || it.entradaQty) || 1),
                  0
                );
              await db.compras.add({
                folio: movFolio,
                date: movDate,
                provider: proveedor,
                items,
                subtotal: tot,
                total: tot,
                caja: sourceCaja,
                usuario,
                status: 'COMPRA',
              });
            }
          }
        }

        // ------------------------------------------------------------
        // C) AUDITORÍA DE INVENTARIO / CONTEO FÍSICO / SANEAMIENTO DE NEGATIVOS
        // ------------------------------------------------------------
        else if (evt.type === 'AUDIT' && evt.payload) {
          const audit = evt.payload;
          const items = Array.isArray(audit.items) ? audit.items : [];
          const auditFolio = String(audit.folio || evt.folio || `AUD-${Date.now().toString().slice(-6)}`);
          const usuario = audit.usuario || audit.user || 'ADMINISTRADOR';
          const auditDate = audit.date || new Date().toISOString();
          const dayKey = extractDayKey(auditDate);
          const syncUid = String(audit.syncUid || audit.eventUid || `${sourceCaja}_${auditFolio}`);
          const isSaneamiento =
            String(audit.mode || '').toUpperCase().includes('SANEAMIENTO') ||
            auditFolio.toUpperCase().startsWith('SANEAMIENTO');

          const alreadyInKardex =
            rolCaja === 'PRINCIPAL'
              ? await hasKardexEntryAlready({ syncUid, folio: auditFolio, caja: sourceCaja, dayKey })
              : false;

          for (const item of items) {
            const prod = await findLocalProduct(item);
            if (!prod || !prod.id) continue;

            const oldStock = item.oldStock !== undefined ? Number(item.oldStock) : Number(prod.stock) || 0;
            const targetStock =
              item.resultingStock !== undefined
                ? Number(item.resultingStock)
                : Number(item.countedQty !== undefined ? item.countedQty : prod.stock);
            const diff = targetStock - oldStock;

            await db.products.update(prod.id, { stock: targetStock });
            inventoryChanged = true;

            if (rolCaja === 'PRINCIPAL' && !alreadyInKardex && diff !== 0) {
              const cost = Number(prod.cost) || 0;
              const price = Number(prod.price) || 0;
              await db.kardex.add({
                syncUid,
                fecha: auditDate,
                tipo: diff > 0 ? 'ENTRADA' : 'MERMA',
                sku: prod.sku,
                productName: isSaneamiento
                  ? `${prod.name} (SANEAMIENTO NEGATIVO → 0)`
                  : `${prod.name} (${diff > 0 ? 'ALTA' : 'BAJA'} POR AUDITORÍA)`,
                cantidad: Math.abs(diff),
                costo: cost,
                costoUnitario: cost,
                precio: price,
                precioVenta: price,
                total: Math.abs(diff) * cost,
                folio: auditFolio,
                proveedor: isSaneamiento
                  ? 'CORRECCIÓN HISTÓRICA DE INVENTARIO'
                  : String((prod as any).supplier || (prod as any).proveedor || prod.supplier_id || 'AJUSTE FÍSICO AUDITORÍA'),
                usuario,
                caja: sourceCaja,
                stockAnterior: oldStock,
                stockNuevo: targetStock,
                detalles: isSaneamiento
                  ? `Saneamiento de negativo a 0 en ${sourceCaja} (Folio #${auditFolio})`
                  : `Ajuste de conteo físico (${audit.mode || 'PARCIAL'}) en ${sourceCaja} (Folio #${auditFolio})`,
              });
            }
          }
        }

        // ------------------------------------------------------------
        // D) DEVOLUCIÓN DE CLIENTE / CANCELACIÓN DE TICKET
        // ------------------------------------------------------------
        else if (evt.type === 'RETURN' && evt.payload) {
          const ret = evt.payload;
          const items = Array.isArray(ret.items) ? ret.items : [];
          const ticketFolio = String(ret.ticketFolio || ret.folio || 'N/A');
          const returnFolio = String(ret.returnFolio || evt.folio || `DEV-${ticketFolio}`);
          const usuario = ret.usuario || 'ADMINISTRADOR';
          const retDate = ret.date || new Date().toISOString();
          const dayKey = extractDayKey(retDate);
          const syncUid = String(ret.syncUid || ret.eventUid || `RET_${sourceCaja}_${ticketFolio}_${retDate.slice(0, 19)}`);

          const alreadyInKardex = await hasKardexEntryAlready({
            syncUid,
            folio: returnFolio,
            tipo: 'DEVOLUCION',
            caja: sourceCaja,
            dayKey,
          });

          if (!alreadyInKardex) {
            let totalDevuelto = 0;
            for (const item of items) {
              const prod = await findLocalProduct(item);
              const qty = Number(item.qty || item.returnedQty || 1);
              const price = Number(item.price || (prod ? prod.price : 0));
              totalDevuelto += qty * price;
              const oldStock = item.oldStock !== undefined ? Number(item.oldStock) : prod ? Number(prod.stock) || 0 : 0;
              const targetStock =
                item.resultingStock !== undefined ? Number(item.resultingStock) : oldStock + qty;

              if (prod && prod.id) {
                await db.products.update(prod.id, { stock: targetStock });
                inventoryChanged = true;
              }

              if (rolCaja === 'PRINCIPAL') {
                await db.kardex.add({
                  syncUid,
                  fecha: retDate,
                  tipo: 'DEVOLUCION',
                  sku: prod ? prod.sku : String(item.sku || 'N/A'),
                  productName: `${prod ? prod.name : item.name || 'PRODUCTO'} (DEVOLUCIÓN TICKET #${ticketFolio})`,
                  cantidad: qty,
                  costo: prod ? prod.cost || 0 : 0,
                  costoUnitario: prod ? prod.cost || 0 : 0,
                  precio: price,
                  precioVenta: price,
                  total: qty * price,
                  folio: returnFolio,
                  proveedor: 'DEVOLUCIÓN DE CLIENTE',
                  usuario,
                  caja: sourceCaja,
                  stockAnterior: oldStock,
                  stockNuevo: targetStock,
                  detalles: `Devolución ${ret.esTotal ? 'total' : 'parcial'} de cliente en ${sourceCaja} (Ticket #${ticketFolio})`,
                });
              }
            }

            if (rolCaja === 'PRINCIPAL') {
              let tk = ret.ticketId ? await db.tickets.get(String(ret.ticketId)) : undefined;
              if (!tk) {
                tk = await db.tickets.filter((t) => String(t.folio) === ticketFolio).first();
              }
              if (tk && tk.id) {
                const updatedItems = Array.isArray(tk.items) ? tk.items.map((x: any) => ({ ...x })) : [];
                for (const rIt of items) {
                  const m = updatedItems.find((x: any) => String(x.sku || x.barcode || '') === String(rIt.sku || ''));
                  if (m) {
                    m.returnedQty = (Number(m.returnedQty) || 0) + (Number(rIt.qty || rIt.returnedQty) || 0);
                  }
                }
                const allReturned =
                  updatedItems.length > 0 &&
                  updatedItems.every((i: any) => (Number(i.returnedQty) || 0) >= (Number(i.cartQty || i.qty) || 0));
                await db.tickets.update(tk.id, {
                  items: updatedItems,
                  total: Math.max(0, (Number(tk.total) || 0) - totalDevuelto),
                  status: ret.esTotal || allReturned ? 'DEVUELTO' : 'DEV. PARCIAL',
                });
              }
            }
          }
        }

        // ------------------------------------------------------------
        // E) ALTA / EDICIÓN / BAJA MANUAL DE PRODUCTO EN CATÁLOGO
        // ------------------------------------------------------------
        else if (evt.type === 'PRODUCT_UPSERT' && evt.payload?.product) {
          const pData = evt.payload.product;
          const folio = String(evt.payload.folio || evt.folio || `CAT-${Date.now().toString().slice(-6)}`);
          const syncUid = String(evt.payload.syncUid || evt.payload.eventUid || `${sourceCaja}_${folio}`);
          const usuario = evt.payload.usuario || 'ADMINISTRADOR';
          const opDate = evt.payload.date || new Date().toISOString();
          const existing = await findLocalProduct(pData);
          const oldStock = evt.payload.oldStock !== undefined ? Number(evt.payload.oldStock) : existing ? Number(existing.stock) || 0 : 0;
          const newStock = Number(pData.stock) || 0;
          const isNew = !existing;

          if (existing && existing.id) {
            await db.products.update(existing.id, { ...pData, id: existing.id, stock: newStock });
          } else {
            const { id: _ignoreId, ...rest } = pData;
            await db.products.add({ ...rest, stock: newStock, status: pData.status || 'ACTIVO' });
          }
          inventoryChanged = true;

          if (rolCaja === 'PRINCIPAL') {
            const diff = newStock - oldStock;
            const alreadyK = await hasKardexEntryAlready({ syncUid, folio, sku: pData.sku });
            if (!alreadyK && ((isNew && newStock !== 0) || (!isNew && diff !== 0))) {
              const qty = Math.abs(isNew ? newStock : diff);
              const cost = Number(pData.cost) || 0;
              await db.kardex.add({
                syncUid,
                fecha: opDate,
                tipo: isNew ? 'ENTRADA' : diff > 0 ? 'ENTRADA' : 'MERMA',
                sku: pData.sku,
                productName: pData.name,
                cantidad: qty,
                costo: cost,
                costoUnitario: cost,
                precio: Number(pData.price) || 0,
                precioVenta: Number(pData.price) || 0,
                total: qty * cost,
                folio,
                proveedor: isNew ? 'ALTA DE PRODUCTO NUEVO' : 'EDICIÓN MANUAL EN CATÁLOGO',
                usuario,
                caja: sourceCaja,
                stockAnterior: isNew ? 0 : oldStock,
                stockNuevo: newStock,
                detalles: isNew
                  ? `Alta de producto nuevo en ${sourceCaja} (Stock inicial: ${newStock})`
                  : `Ajuste manual en catálogo desde ${sourceCaja} (${oldStock} → ${newStock})`,
              });
            }
          }
        } else if (evt.type === 'PRODUCT_DELETE' && evt.payload?.product) {
          const pData = evt.payload.product;
          const folio = String(evt.payload.folio || evt.folio || `BAJA-${Date.now().toString().slice(-6)}`);
          const syncUid = String(evt.payload.syncUid || evt.payload.eventUid || `${sourceCaja}_${folio}`);
          const existing = await findLocalProduct(pData);
          const oldStock = existing ? Number(existing.stock) || 0 : Number(evt.payload.oldStock) || 0;
          if (existing && existing.id) {
            await db.products.delete(existing.id);
            inventoryChanged = true;
          }
          if (rolCaja === 'PRINCIPAL') {
            const alreadyK = await hasKardexEntryAlready({ syncUid, folio, sku: pData.sku });
            if (!alreadyK) {
              await db.kardex.add({
                syncUid,
                fecha: evt.payload.date || new Date().toISOString(),
                tipo: 'MERMA',
                sku: pData.sku,
                productName: `${pData.name} (BAJA DE CATÁLOGO)`,
                cantidad: Math.abs(oldStock),
                costo: Number(pData.cost) || 0,
                precio: Number(pData.price) || 0,
                total: Math.abs(oldStock) * (Number(pData.cost) || 0),
                folio,
                proveedor: 'BAJA EN CATÁLOGO',
                usuario: evt.payload.usuario || 'ADMINISTRADOR',
                caja: sourceCaja,
                stockAnterior: oldStock,
                stockNuevo: 0,
                detalles: `Producto eliminado del catálogo en ${sourceCaja}`,
              });
            }
          }
        } else if (evt.type === 'CATALOG_UPDATE' && rolCaja === 'SECUNDARIA') {
          try {
            const r = await fetch(`${baseUrl}/api/get-master-db`, { cache: 'no-store' });
            if (r.ok) {
              const prods = await r.json();
              if (Array.isArray(prods) && prods.length > 0) {
                await db.products.bulkPut(
                  prods.map((p: any) => ({
                    ...p,
                    id: p.id ? Number(p.id) : undefined,
                    stock: p.stock !== undefined ? Number(p.stock) : 0,
                    price: Number(p.price) || 0,
                    cost: Number(p.cost) || 0,
                  }))
                );
                inventoryChanged = true;
              }
            }
          } catch {}
        }

        if (evt.id && evt.id > lastId) {
          lastId = evt.id;
        }
      }

      if (lastId > 0) {
        setLastPcSyncEventId(lastId);
      }

      if (inventoryChanged) {
        console.log('🔄 [LIVE SYNC PC] Inventario y Kárdex actualizados por operación en red.');
        productIndex.init().catch(console.warn);
      }
    }

    // 5. EN CAJA 1 PRINCIPAL: RECONCILIACIÓN PERIÓDICA CON nexus_master_db.json (CADA 25S Y AL ARRANCAR)
    if (rolCaja === 'PRINCIPAL' && Date.now() - lastReconcileTs > 25000) {
      lastReconcileTs = Date.now();
      await reconcileRemoteHistoryIntoPrincipal();
    }
  } catch (err) {
    console.warn('⚠️ [LIVE SYNC PC] Error en ciclo de sincronización:', err);
  } finally {
    isSyncing = false;
  }
}

/** Inicia el motor unificado de sincronización de la PC */
export function startPcLiveSyncEngine(): () => void {
  if (syncIntervalTimer) clearInterval(syncIntervalTimer);

  runPcSyncCycle().catch(console.warn);

  syncIntervalTimer = setInterval(() => {
    runPcSyncCycle().catch(console.warn);
  }, 2500);

  const handleFocus = () => runPcSyncCycle().catch(console.warn);
  const handleOnline = () => runPcSyncCycle().catch(console.warn);
  window.addEventListener('focus', handleFocus);
  window.addEventListener('online', handleOnline);

  return () => {
    if (syncIntervalTimer) clearInterval(syncIntervalTimer);
    window.removeEventListener('focus', handleFocus);
    window.removeEventListener('online', handleOnline);
  };
}
