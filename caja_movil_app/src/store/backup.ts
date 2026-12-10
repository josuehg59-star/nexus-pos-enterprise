import { db } from './database';
import {
  getSyncServerBaseUrl,
  autoDiscoverMasterServer,
  flushOfflineSyncQueue,
} from './syncClient';
import { runSyncCycle } from './liveSyncEngine';

// Claves de localStorage que forman parte de la configuración del negocio
const LS_KEYS = [
  'ticketLogo',
  'pausedSales',
  'comprasDia',
  'nexus_nombreNegocio',
  'nexus_rfc',
  'nexus_eslogan',
  'nexus_telefono',
  'nexus_email',
  'nexus_direccion',
];

const TABLES = ['products', 'clients', 'tickets', 'providers', 'kardex', 'cortes', 'turnos', 'compras'] as const;

export interface NexusBackup {
  version: number;
  type: 'nexus_backup';
  timestamp: string;
  collections: Record<string, any[]>;
  settings: Record<string, string>;
}

export async function buildBackup(): Promise<NexusBackup> {
  const collections: Record<string, any[]> = {};
  for (const t of TABLES) {
    collections[t] = await (db as any)[t].toArray();
  }
  const settings: Record<string, string> = {};
  for (const k of LS_KEYS) {
    const v = localStorage.getItem(k);
    if (v !== null) settings[k] = v;
  }
  return { version: 2, type: 'nexus_backup', timestamp: new Date().toISOString(), collections, settings };
}

export function downloadBackupFile(data: NexusBackup) {
  const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `NEXUS_BACKUP_${new Date().toISOString().replace(/[:.]/g, '-')}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

/** Restaura un respaldo NEXUS. Si replace=true vacía las tablas antes. */
export async function restoreBackup(data: NexusBackup, replace = false) {
  if (!data || data.type !== 'nexus_backup' || !data.collections) {
    throw new Error('Formato no reconocido');
  }
  await db.transaction('rw', TABLES.map(t => (db as any)[t]), async () => {
    for (const t of TABLES) {
      const rows = data.collections[t];
      if (!Array.isArray(rows)) continue;
      if (replace) await (db as any)[t].clear();
      await (db as any)[t].bulkPut(rows);
    }
  });
  if (data.settings) {
    for (const [k, v] of Object.entries(data.settings)) localStorage.setItem(k, v);
  }
}

export async function backupToDisk(): Promise<boolean> {
  return true;
}

/** Sube automáticamente todas las ventas y movimientos acumulados offline */
export async function pushPendingOfflineSales() {
  await flushOfflineSyncQueue(false);
}

/** Delegado al motor unificado liveSyncEngine para evitar cursores duplicados */
export async function pollMobileSync() {
  await runSyncCycle();
}

let mutationCounter = 1;
export function notifyDataMutation() {
  mutationCounter++;
  void mutationCounter;
}

let started = false;
export function startAutoBackup() {
  if (started) return;
  started = true;
  autoRecoverIfEmpty(false).catch(() => {});
  // El ciclo continuo lo ejecuta startLiveSyncEngine() en App.tsx; aquí solo disparamos un arranque temprano
  setTimeout(() => {
    runSyncCycle().catch(() => {});
  }, 600);
}

/** Si la base local en el celular está vacía o se fuerza, descarga el catálogo completo del Maestro 3008 */
export async function autoRecoverIfEmpty(force = false) {
  try {
    const n = await db.products.count();
    if (n > 0 && !force) return false;

    let baseUrl = getSyncServerBaseUrl();
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4500);
    let r3008 = await fetch(`${baseUrl}/api/get-master-db`, { signal: controller.signal }).catch(() => null);
    clearTimeout(timer);

    if (!r3008 || !r3008.ok) {
      const found = await autoDiscoverMasterServer(true);
      if (found.found && found.hostPort) {
        baseUrl = getSyncServerBaseUrl();
        r3008 = await fetch(`${baseUrl}/api/get-master-db`).catch(() => null);
      }
    }

    if (r3008 && r3008.ok) {
      const masterProds = await r3008.json();
      if (Array.isArray(masterProds) && masterProds.length > 0) {
        await db.products.bulkPut(masterProds.map((p: any) => ({
          ...p,
          id: p.id ? Number(p.id) : undefined,
          stock: p.stock !== undefined ? Number(p.stock) : 0,
          price: Number(p.price) || 0,
          cost: Number(p.cost) || 0
        })));
        console.log(`✅ [AUTO-RECOVER MÓVIL] ${masterProds.length} productos cargados desde el Servidor Maestro.`);
        return true;
      }
    }
    return false;
  } catch {
    return false;
  }
}
