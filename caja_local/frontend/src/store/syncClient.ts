import { useSettings } from './useSettings';

export function normalizeServerHostPort(rawIp: string): string {
  let ip = (rawIp || '').trim();
  if (!ip) return '127.0.0.1:3008';
  ip = ip.replace(/^https?:\/\//i, '').replace(/\/+$/, '');
  if (!ip.includes(':')) ip = `${ip}:3008`;
  return ip;
}

export function getSyncServerBaseUrl(): string {
  const { rolCaja, servidorIp } = useSettings.getState();
  if (rolCaja === 'PRINCIPAL') {
    return 'http://127.0.0.1:3008';
  }
  let ip = (servidorIp || '').trim();
  if (!ip) return 'http://127.0.0.1:3008';
  if (ip.endsWith('/')) ip = ip.slice(0, -1);
  if (!ip.includes(':')) ip = `${ip}:3008`;
  return ip.startsWith('http') ? ip : `http://${ip}`;
}

export interface DiscoveredMasterResult {
  found: boolean;
  ip?: string;
  hostPort?: string;
  hostname?: string;
  productsCount?: number;
  ticketsCount?: number;
  message?: string;
}

export async function probeSyncEndpoint(baseUrl: string, timeoutMs = 1000): Promise<any | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const clean = baseUrl.endsWith('/') ? baseUrl.slice(0, -1) : baseUrl;
    const url = clean.startsWith('http') ? clean : `http://${clean}`;
    const res = await fetch(`${url}/api/ping`, { signal: controller.signal, cache: 'no-store' });
    clearTimeout(timer);
    if (!res.ok) return null;
    const data = await res.json().catch(() => null);
    if (data && data.status === 'ONLINE') return data;
    return null;
  } catch {
    clearTimeout(timer);
    return null;
  }
}

export async function getOwnLocalNetworkInfo(): Promise<{ selfIps: Set<string>; prefixes: Set<string> }> {
  const selfIps = new Set<string>(['127.0.0.1', 'localhost']);
  const prefixes = new Set<string>();

  const addIp = (ip: string) => {
    if (!ip || ip.startsWith('127.') || ip.startsWith('169.254.')) return;
    selfIps.add(ip);
    const parts = ip.split('.');
    if (parts.length === 4) {
      prefixes.add(`${parts[0]}.${parts[1]}.${parts[2]}.`);
    }
  };

  // 1. Vía Node/Electron os.networkInterfaces() si está disponible
  try {
    const req = (window as any).require;
    if (req) {
      const osMod = req('os');
      const nets = osMod.networkInterfaces();
      for (const dev of Object.keys(nets)) {
        for (const net of nets[dev] || []) {
          if (net && (net.family === 'IPv4' || net.family === 4) && !net.internal) {
            addIp(net.address);
          }
        }
      }
    }
  } catch {}

  // 2. Vía servidor local :3008 propio (funciona tanto en Electron como en navegador web)
  try {
    const localPing = await probeSyncEndpoint('http://127.0.0.1:3008', 600);
    if (localPing && Array.isArray(localPing.ips)) {
      localPing.ips.forEach((ip: string) => addIp(ip));
    }
  } catch {}

  return { selfIps, prefixes };
}

export function isPingFromSelf(pingData: any, selfIps: Set<string>, checkedHostPort?: string): boolean {
  if (!pingData) return false;
  const hostOnly = checkedHostPort ? normalizeServerHostPort(checkedHostPort).split(':')[0].toLowerCase() : '';
  if (hostOnly === '127.0.0.1' || hostOnly === 'localhost' || (hostOnly && selfIps.has(hostOnly))) {
    return true;
  }
  if (Array.isArray(pingData.ips)) {
    return pingData.ips.some((ip: string) => selfIps.has(ip));
  }
  return false;
}

let activeDiscoveryPromise: Promise<DiscoveredMasterResult> | null = null;

/**
 * Busca automáticamente en la red local (por nombre de host y escaneo rápido /24 en puerto :3008)
 * la PC Principal (Caja 1) cuando su IP cambia por DHCP, y actualiza servidorIp automáticamente.
 */
export async function autoDiscoverMasterServer(saveIfFound = true): Promise<DiscoveredMasterResult> {
  if (activeDiscoveryPromise) return activeDiscoveryPromise;

  activeDiscoveryPromise = (async (): Promise<DiscoveredMasterResult> => {
    try {
      const { servidorIp } = useSettings.getState();
      const { selfIps, prefixes } = await getOwnLocalNetworkInfo();

      // Agregar también el prefijo de la última IP conocida por si cambió el último octeto
      const prevHost = normalizeServerHostPort(servidorIp || '').split(':')[0];
      const prevParts = prevHost.split('.');
      if (prevParts.length === 4 && prevParts.every(p => /^\d+$/.test(p))) {
        prefixes.add(`${prevParts[0]}.${prevParts[1]}.${prevParts[2]}.`);
      }

      if (prefixes.size === 0) {
        prefixes.add('192.168.100.');
        prefixes.add('192.168.1.');
        prefixes.add('192.168.0.');
      }

      // 1. Prueba instantánea por nombre de host guardado o estándar ("Caja-servidor")
      const savedHostname = localStorage.getItem('nexus_servidorHostname') || '';
      const hostCandidates = Array.from(new Set([savedHostname, 'Caja-servidor', 'Caja-servidor.local'].filter(Boolean)));
      for (const h of hostCandidates) {
        const ping = await probeSyncEndpoint(`http://${h}:3008`, 1100);
        if (ping && !isPingFromSelf(ping, selfIps)) {
          const prods = Number(ping.productsCount) || 0;
          const tks = Number(ping.ticketsCount) || 0;
          if (prods > 0 || tks > 0 || ping.hasMasterData) {
            const resolvedIp = (Array.isArray(ping.ips) && ping.ips[0]) ? ping.ips[0] : h;
            const hostPort = `${resolvedIp}:3008`;
            if (saveIfFound) {
              useSettings.getState().setSettings({ servidorIp: hostPort });
              if (ping.hostname) localStorage.setItem('nexus_servidorHostname', ping.hostname);
            }
            console.log(`🔄 [AUTO-DISCOVERY] Caja 1 localizada por nombre (${h}) -> ${hostPort} (${prods} productos)`);
            return { found: true, ip: resolvedIp, hostPort, hostname: ping.hostname, productsCount: prods, ticketsCount: tks };
          }
        }
      }

      // 2. Escaneo paralelo rápido de toda la subred local en lotes de 64 IPs
      const candidates: Array<{ ip: string; ping: any }> = [];
      for (const prefix of Array.from(prefixes)) {
        const ipsToScan: string[] = [];
        for (let i = 1; i <= 254; i++) {
          const ip = `${prefix}${i}`;
          if (!selfIps.has(ip)) ipsToScan.push(ip);
        }

        const BATCH_SIZE = 64;
        for (let idx = 0; idx < ipsToScan.length; idx += BATCH_SIZE) {
          const batch = ipsToScan.slice(idx, idx + BATCH_SIZE);
          const results = await Promise.all(
            batch.map(async (ip) => {
              const ping = await probeSyncEndpoint(`http://${ip}:3008`, 950);
              return ping ? { ip, ping } : null;
            })
          );
          for (const r of results) {
            if (r && !isPingFromSelf(r.ping, selfIps, r.ip)) {
              candidates.push(r);
            }
          }
          // Si ya encontramos un servidor con catálogo completo (> 0 productos), terminar rápido
          if (candidates.some(c => (Number(c.ping.productsCount) || 0) > 0 || c.ping.hasMasterData)) {
            break;
          }
        }
      }

      if (candidates.length === 0) {
        return { found: false, message: 'No se encontró ninguna Caja 1 activa en puerto :3008 dentro de la red local.' };
      }

      // Elegir la mejor Caja 1: prioridad absoluta a la que tiene productos/tickets reales
      const withData = candidates.filter(c => (Number(c.ping.productsCount) || 0) > 0 || (Number(c.ping.ticketsCount) || 0) > 0 || c.ping.hasMasterData);
      const savedHostMatch = savedHostname ? candidates.find(c => c.ping.hostname === savedHostname) : undefined;
      const pool = withData.length > 0 ? withData : (savedHostMatch ? [savedHostMatch] : []);

      if (pool.length === 0) {
        return { found: false, message: 'Se detectaron otras terminales en red pero ninguna tiene el catálogo maestro cargado.' };
      }

      pool.sort((a, b) => {
        const pDiff = (Number(b.ping.productsCount) || 0) - (Number(a.ping.productsCount) || 0);
        if (pDiff !== 0) return pDiff;
        return (Number(b.ping.ticketsCount) || 0) - (Number(a.ping.ticketsCount) || 0);
      });

      const best = pool[0];
      const hostPort = `${best.ip}:3008`;
      const prods = Number(best.ping.productsCount) || 0;
      const tks = Number(best.ping.ticketsCount) || 0;

      if (saveIfFound) {
        useSettings.getState().setSettings({ servidorIp: hostPort });
        if (best.ping.hostname) localStorage.setItem('nexus_servidorHostname', best.ping.hostname);
      }

      console.log(`🔄 [AUTO-DISCOVERY] Caja 1 actualizada automáticamente a ${hostPort} (${prods} productos)`);
      return { found: true, ip: best.ip, hostPort, hostname: best.ping.hostname, productsCount: prods, ticketsCount: tks };
    } catch (err: any) {
      return { found: false, message: err?.message || 'Error buscando en la red' };
    } finally {
      activeDiscoveryPromise = null;
    }
  })();

  return activeDiscoveryPromise;
}

/** Envía una venta realizada en esta caja al Servidor Maestro para descontar stock en red */
export async function sendSaleToMaster(ticket: any): Promise<boolean> {
  try {
    const baseUrl = getSyncServerBaseUrl();
    const { cajaNombre, activeUser } = useSettings.getState();
    const payload = {
      ...ticket,
      caja: ticket.caja || cajaNombre || 'CAJA 1 - PRINCIPAL',
      cajero: ticket.cajero || activeUser?.name || 'ADMINISTRADOR',
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(`${baseUrl}/api/sync-sale`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timer);
    return res.ok;
  } catch (e) {
    console.warn('⚠️ No se pudo enviar venta al Maestro en vivo (modo offline local activo):', e);
    return false;
  }
}

/** Envía un movimiento de inventario (Entrada/Compra, Merma, Devolución a proveedor) */
export async function sendMovementToMaster(movement: {
  tipo: 'ENTRADA' | 'SALIDA' | 'MERMA' | 'DEVOLUCION';
  folio: string;
  proveedor?: string;
  detalles?: string;
  items: Array<{
    id?: number;
    sku: string;
    name: string;
    qty: number;
    cost?: number;
    price?: number;
    ieps?: number;
    iva?: number;
  }>;
}): Promise<boolean> {
  try {
    const baseUrl = getSyncServerBaseUrl();
    const { cajaNombre, activeUser } = useSettings.getState();
    const payload = {
      ...movement,
      caja: cajaNombre || 'CAJA 1 - PRINCIPAL',
      usuario: activeUser?.name || 'ADMINISTRADOR',
      date: new Date().toISOString()
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 8000);
    const res = await fetch(`${baseUrl}/api/sync-movement`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timer);
    return res.ok;
  } catch (e) {
    console.warn('⚠️ No se pudo enviar movimiento al Maestro (modo offline local activo):', e);
    return false;
  }
}

/** Envía un ajuste de conteo físico o auditoría al Servidor Maestro */
export async function sendAuditToMaster(audit: {
  folio: string;
  mode?: string;
  items: Array<{
    id?: number;
    sku: string;
    name: string;
    countedQty: number;
    stock: number;
  }>;
}): Promise<boolean> {
  try {
    const baseUrl = getSyncServerBaseUrl();
    const { cajaNombre, activeUser } = useSettings.getState();
    const payload = {
      ...audit,
      caja: cajaNombre || 'CAJA 1 - PRINCIPAL',
      usuario: activeUser?.name || 'ADMINISTRADOR',
      date: new Date().toISOString()
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10000);
    const res = await fetch(`${baseUrl}/api/sync-audit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timer);
    return res.ok;
  } catch (e) {
    console.warn('⚠️ No se pudo enviar auditoría al Maestro:', e);
    return false;
  }
}

/** Envía una devolución de venta / cancelación de ticket al Servidor Maestro para reintegrar stock */
export async function sendReturnToMaster(returnPayload: {
  ticketFolio?: string | number;
  esTotal: boolean;
  items: Array<{
    sku: string;
    name: string;
    qty: number;
    price?: number;
  }>;
}): Promise<boolean> {
  try {
    const baseUrl = getSyncServerBaseUrl();
    const { cajaNombre, activeUser } = useSettings.getState();
    const payload = {
      ...returnPayload,
      caja: cajaNombre || 'CAJA 1 - PRINCIPAL',
      usuario: activeUser?.name || 'ADMINISTRADOR'
    };
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 6000);
    const res = await fetch(`${baseUrl}/api/sync-return`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal
    });
    clearTimeout(timer);
    return res.ok;
  } catch (e) {
    console.warn('⚠️ No se pudo enviar devolución al Maestro:', e);
    return false;
  }
}
