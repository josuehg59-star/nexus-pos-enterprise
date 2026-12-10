const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');
const dgram = require('dgram');
const net = require('net');
const dns = require('dns');

const PORT = 3008;
const UDP_DISCOVERY_PORT = 3009;
const UDP_MULTICAST_ADDR = '239.255.42.99';
const MDNS_PORT = 5353;
const MDNS_ADDR = '224.0.0.251';
const BACKUP_DIR = path.join(os.homedir(), 'Documents', 'NEXUS RESPALDOS');
const LOCAL_DB_FILE = path.join(BACKUP_DIR, 'nexus_master_db.json');
const EVENTS_LOG_FILE = path.join(BACKUP_DIR, 'nexus_sync_events.json');

// Registro temporal de productos modificados por terminales remotas para evitar pisadas de stock
const recentProductTouchMap = new Map(); // skuLower -> { stock: number, ts: number }

function markProductTouchedRemotely(sku, stock) {
  if (!sku) return;
  recentProductTouchMap.set(String(sku).trim().toLowerCase(), {
    stock: Number(stock) || 0,
    ts: Date.now()
  });
}

function ensureDir() {
  if (!fs.existsSync(BACKUP_DIR)) fs.mkdirSync(BACKUP_DIR, { recursive: true });
}

// Cola PERSISTENTE de eventos con ID consecutivo y serverEpoch en disco (resiste apagones y reinicios)
let serverEpoch = `EPOCH-${Date.now()}`;
let syncEventCounter = 0;
let recentSyncEvents = [];

function loadSyncEventsFromDisk() {
  try {
    ensureDir();
    if (fs.existsSync(EVENTS_LOG_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(EVENTS_LOG_FILE, 'utf8'));
      if (parsed && typeof parsed === 'object') {
        if (parsed.serverEpoch) serverEpoch = String(parsed.serverEpoch);
        if (Array.isArray(parsed.events)) recentSyncEvents = parsed.events.slice(-3000);
        const maxEvtId = recentSyncEvents.reduce((m, e) => Math.max(m, Number(e && e.id) || 0), 0);
        syncEventCounter = Math.max(Number(parsed.counter) || 0, maxEvtId);
      }
    } else {
      saveSyncEventsToDisk();
    }
  } catch (e) {
    console.warn('⚠️ [SYNC 3008] No se pudo leer bitácora previa de eventos, iniciando nueva:', e.message);
  }
}

function saveSyncEventsToDisk() {
  try {
    ensureDir();
    const payload = {
      serverEpoch,
      counter: syncEventCounter,
      updatedAt: Date.now(),
      events: recentSyncEvents.slice(-3000)
    };
    fs.writeFileSync(EVENTS_LOG_FILE, JSON.stringify(payload), 'utf8');
  } catch (e) {
    console.warn('⚠️ [SYNC 3008] Error guardando bitácora de eventos:', e.message);
  }
}

loadSyncEventsFromDisk();

function broadcastSyncEvent(type, payload, folio, sourceCaja) {
  const evt = {
    id: ++syncEventCounter,
    serverEpoch,
    timestamp: Date.now(),
    type,
    payload,
    folio: folio || `EVT-${Date.now()}`,
    sourceCaja: sourceCaja || 'DESCONOCIDO'
  };
  recentSyncEvents.push(evt);
  if (recentSyncEvents.length > 3000) recentSyncEvents.shift();
  saveSyncEventsToDisk();
  console.log(`📡 [SYNC 3008] Evento persistente #${evt.id}: ${type} (Folio: ${evt.folio}, Caja: ${evt.sourceCaja})`);
  return evt;
}

function getLocalIpv4Details() {
  const list = [];
  const nets = os.networkInterfaces();
  for (const name of Object.keys(nets)) {
    for (const iface of (nets[name] || [])) {
      if ((iface.family === 'IPv4' || iface.family === 4) && !iface.internal && !iface.address.startsWith('169.254.')) {
        const ipParts = iface.address.split('.').map(Number);
        const maskParts = (iface.netmask || '255.255.255.0').split('.').map(Number);
        let broadcast = '255.255.255.255';
        if (ipParts.length === 4 && maskParts.length === 4) {
          broadcast = ipParts.map((octet, idx) => (octet | (~maskParts[idx] & 255))).join('.');
        }
        list.push({
          name,
          address: iface.address,
          netmask: iface.netmask || '255.255.255.0',
          broadcast,
          prefix: ipParts.slice(0, 3).join('.') + '.'
        });
      }
    }
  }
  return list;
}

function getLatestBackup() {
  ensureDir();
  if (!fs.existsSync(BACKUP_DIR)) return null;
  const files = fs.readdirSync(BACKUP_DIR)
    .filter(f => f.startsWith('NEXUS_BACKUP_') && f.endsWith('.json'))
    .map(f => ({ name: f, time: fs.statSync(path.join(BACKUP_DIR, f)).mtime.getTime() }))
    .sort((a, b) => b.time - a.time);
  return files.length > 0 ? path.join(BACKUP_DIR, files[0].name) : null;
}

function readMasterJSON() {
  ensureDir();
  const latestBackup = getLatestBackup();
  const files = [LOCAL_DB_FILE, latestBackup].filter(Boolean);
  for (const f of files) {
    if (f && fs.existsSync(f)) {
      try {
        const raw = JSON.parse(fs.readFileSync(f, 'utf8'));
        return { data: raw, filePath: f };
      } catch(e) {}
    }
  }
  // En una PC nueva o limpia, inicia sin productos ni ventas quemadas
  return { data: { products: [], tickets: [], kardex: [] }, filePath: LOCAL_DB_FILE };
}

function getMasterProducts() {
  const { data } = readMasterJSON();
  if (Array.isArray(data)) return data;
  if (data.products && Array.isArray(data.products)) return data.products;
  if (data.collections && data.collections.products && Array.isArray(data.collections.products)) return data.collections.products;
  if (data.data && data.data.products) return data.data.products;
  return [];
}

function saveMasterJSON(dataObj) {
  try {
    ensureDir();
    const str = JSON.stringify(dataObj, null, 2);
    fs.writeFileSync(LOCAL_DB_FILE, str, 'utf8');
  } catch(e) {
    console.error('Error guardando master JSON:', e);
  }
}

function findProductInMasterList(prodsList, item) {
  if (!Array.isArray(prodsList) || !item) return null;
  const code = String(item.sku || item.barcode || item.cod || item.code || '').trim().toLowerCase();
  const targetName = String(item.name || item.productName || '').trim().toLowerCase();

  if (code) {
    const byCode = prodsList.find(p => {
      if (!p) return false;
      const pSku = String(p.sku || p.barcode || '').trim().toLowerCase();
      if (pSku && pSku === code) return true;
      if (p.barcode2) {
        const b2List = String(p.barcode2).toLowerCase().split(/[,|;]+/).map(s => s.trim());
        if (b2List.includes(code)) return true;
      }
      if (p.barcode3) {
        const b3List = String(p.barcode3).toLowerCase().split(/[,|;]+/).map(s => s.trim());
        if (b3List.includes(code)) return true;
      }
      return false;
    });
    if (byCode) return byCode;
  }

  if (item.id !== undefined && item.id !== null) {
    const byId = prodsList.find(p => p && String(p.id) === String(item.id));
    if (byId) return byId;
  }

  if (targetName) {
    const byName = prodsList.find(p => p && p.name && String(p.name).trim().toLowerCase() === targetName);
    if (byName) return byName;
  }

  return null;
}

/**
 * Repara automáticamente al iniciar cualquier ticket remoto (celular / cajas 2-10)
 * que haya quedado en nexus_master_db.json sin descontar stock ni registrar en Kardex
 * (por ejemplo, cuando coincidió un folio corto MOV-0003 con otro de un mes anterior).
 */
function reconcileUnprocessedRemoteTicketsOnBoot() {
  try {
    const { data } = readMasterJSON();
    if (!data || !Array.isArray(data.tickets) || data.tickets.length === 0) return;
    const prodsList = Array.isArray(data.products) ? data.products : [];
    if (!Array.isArray(data.kardex)) data.kardex = [];

    let repairedTickets = 0;
    for (const t of data.tickets) {
      if (!t || !t.id || t.stockReconciled) continue;
      const cajaUp = String(t.caja || '').trim().toUpperCase();
      if (!cajaUp || cajaUp.includes('PRINCIPAL') || cajaUp === 'CAJA 1') continue;
      const dateStr = String(t.date || t.fecha || '');
      if (!dateStr || dateStr < '2026-12-01') continue;

      const ticketDatePrefix = dateStr.slice(0, 10);
      const rawFolio = String(t.folio || '');
      const kardexFolio = rawFolio.startsWith('VTA-') ? rawFolio : `VTA-${rawFolio}`;

      const hasKardexForThisExactTicket = data.kardex.some(k => {
        if (!k) return false;
        if (k.syncUid && String(k.syncUid) === String(t.id)) return true;
        const kFolio = String(k.folio || '');
        if (kFolio !== kardexFolio && kFolio !== rawFolio) return false;
        const kDate = String(k.fecha || '');
        if (kDate.slice(0, 10) === ticketDatePrefix) return true;
        // Formato local DD/MM/YYYY
        const [yyyy, mm, dd] = ticketDatePrefix.split('-');
        if (yyyy && mm && dd && (kDate.startsWith(`${dd}/${mm}/${yyyy}`) || kDate.startsWith(`${Number(dd)}/${Number(mm)}/${yyyy}`))) {
          return true;
        }
        return false;
      });

      if (hasKardexForThisExactTicket) {
        t.stockReconciled = true;
        continue;
      }

      // Este ticket remoto nunca descontó inventario ni generó Kardex -> aplicarlo ahora
      const items = Array.isArray(t.items) ? t.items : (Array.isArray(t.cart) ? t.cart : []);
      const saleUsuario = t.cajero || t.usuario || 'ADMINISTRADOR';
      for (const item of items) {
        const prod = findProductInMasterList(prodsList, item);
        const qty = Number(item.cartQty || item.qty || item.cantidad || 1);
        const price = Number(item.price || (prod ? prod.price : 0));
        const cost = Number(item.cost || (prod ? prod.cost : 0));
        const oldStock = prod ? (Number(prod.stock) || 0) : 0;
        const newStock = oldStock - qty;
        if (prod) {
          prod.stock = newStock;
          markProductTouchedRemotely(prod.sku, newStock);
        }
        item.resultingStock = newStock;

        data.kardex.push({
          syncUid: String(t.id),
          fecha: t.date || new Date().toISOString(),
          sku: prod ? prod.sku : String(item.sku || item.barcode || 'N/A'),
          productName: prod ? prod.name : String(item.name || 'PRODUCTO REMOTO'),
          tipo: 'SALIDA',
          detalles: `VENTA DESDE ${t.caja} (FOLIO #${rawFolio})`,
          cantidad: qty,
          folio: kardexFolio,
          usuario: saleUsuario,
          caja: t.caja,
          stockAnterior: oldStock,
          stockNuevo: newStock,
          costo: cost,
          costoUnitario: cost,
          precio: price,
          precioVenta: price,
          total: Number(item.lineTotal || (price * qty)),
          proveedor: String(prod ? (prod.supplier || prod.proveedor || prod.supplier_id || 'VENTA POS') : (item.supplier || 'VENTA POS'))
        });
      }

      t.stockReconciled = true;
      t.synced = true;
      repairedTickets++;
      broadcastSyncEvent('SALE', t, rawFolio, t.caja);
      console.log(`🛠️ [AUTO-RECONCILIACIÓN] Venta remota recuperada y stock descontado: Folio #${rawFolio} ($${t.total}) de ${t.caja}`);
    }

    if (repairedTickets > 0) {
      saveMasterJSON(data);
    }
  } catch (err) {
    console.warn('⚠️ [AUTO-RECONCILIACIÓN] Error verificando tickets pendientes:', err.message);
  }
}

// ==========================================================
// DESCUBRIMIENTO AUTOMÁTICO DE RED (UDP :3009 + mDNS + TCP)
// ==========================================================
const knownLanMasters = new Map(); // ip -> { ip, port, hostname, productsCount, ticketsCount, lastSeen }
let udpDiscoverySocket = null;

function buildMasterBeaconBuffer() {
  const { data: masterData } = readMasterJSON();
  const prodsCount = getMasterProducts().length;
  const ticketsCount = Array.isArray(masterData && masterData.tickets) ? masterData.tickets.length : 0;
  if (prodsCount === 0 && ticketsCount === 0) return null; // Solo anuncia como Maestro si tiene datos reales

  const ipDetails = getLocalIpv4Details();
  const ips = ipDetails.map(i => i.address);
  return Buffer.from(JSON.stringify({
    magic: 'NEXUS_MASTER_V2',
    hostname: os.hostname(),
    mdnsHost: 'nexuspos.local',
    port: PORT,
    ips,
    productsCount: prodsCount,
    ticketsCount: ticketsCount,
    serverEpoch,
    latestEventId: syncEventCounter,
    ts: Date.now()
  }), 'utf8');
}

function startUdpDiscoveryService() {
  try {
    const sock = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    udpDiscoverySocket = sock;

    sock.on('error', (err) => {
      console.warn('⚠️ [UDP 3009] Aviso socket descubrimiento:', err.message);
    });

    sock.on('message', (msg, rinfo) => {
      try {
        const txt = msg.toString('utf8').trim();
        if (txt.startsWith('NEXUS_DISCOVER_MASTER')) {
          const reply = buildMasterBeaconBuffer();
          if (reply) {
            sock.send(reply, 0, reply.length, rinfo.port, rinfo.address, () => {});
          }
          return;
        }
        if (txt.startsWith('{')) {
          const parsed = JSON.parse(txt);
          if (parsed && parsed.magic === 'NEXUS_MASTER_V2') {
            const selfSet = new Set(getLocalIpv4Details().map(i => i.address));
            const senderIp = rinfo.address;
            if (senderIp && !selfSet.has(senderIp) && !senderIp.startsWith('127.')) {
              knownLanMasters.set(senderIp, {
                ip: senderIp,
                port: Number(parsed.port) || PORT,
                hostname: parsed.hostname || '',
                productsCount: Number(parsed.productsCount) || 0,
                ticketsCount: Number(parsed.ticketsCount) || 0,
                lastSeen: Date.now()
              });
            }
          }
        }
      } catch (_) {}
    });

    sock.bind(UDP_DISCOVERY_PORT, '0.0.0.0', () => {
      try { sock.setBroadcast(true); } catch (_) {}
      try { sock.addMembership(UDP_MULTICAST_ADDR); } catch (_) {}
      console.log(`📡 [UDP ${UDP_DISCOVERY_PORT}] Faro automático LAN activo para detección instantánea de IP.`);

      const emitBeacon = () => {
        const buf = buildMasterBeaconBuffer();
        if (!buf) return;
        const targets = new Set(['255.255.255.255', UDP_MULTICAST_ADDR]);
        for (const iface of getLocalIpv4Details()) {
          if (iface.broadcast) targets.add(iface.broadcast);
        }
        for (const addr of targets) {
          try { sock.send(buf, 0, buf.length, UDP_DISCOVERY_PORT, addr, () => {}); } catch (_) {}
        }
      };

      setTimeout(emitBeacon, 600);
      setInterval(emitBeacon, 3000);
    });
  } catch (e) {
    console.warn('⚠️ [UDP 3009] No se pudo iniciar servicio UDP:', e.message);
  }
}

function startMdnsResponder() {
  try {
    const mdns = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    mdns.on('error', () => {});

    mdns.on('message', (buf, rinfo) => {
      try {
        if (!buf || buf.length < 17) return;
        const flags = buf.readUInt16BE(2);
        if ((flags & 0x8000) !== 0) return; // Ignorar respuestas
        const qdCount = buf.readUInt16BE(4);
        if (qdCount < 1) return;

        // Leer primer QNAME
        const labels = [];
        let offset = 12;
        while (offset < buf.length) {
          const len = buf[offset];
          if (len === 0) { offset++; break; }
          if ((len & 0xc0) === 0xc0) { offset += 2; break; }
          if (offset + 1 + len > buf.length) return;
          labels.push(buf.slice(offset + 1, offset + 1 + len).toString('utf8'));
          offset += 1 + len;
        }
        if (offset + 4 > buf.length) return;
        const qType = buf.readUInt16BE(offset); // 1 = A, 255 = ANY
        if (qType !== 1 && qType !== 255) return;

        const qName = labels.join('.').toLowerCase();
        const myHostLocal = `${os.hostname().toLowerCase()}.local`;
        if (qName !== 'nexuspos.local' && qName !== myHostLocal) return;

        // Solo responder si esta PC es el Maestro con datos
        if (!buildMasterBeaconBuffer()) return;

        const ipDetails = getLocalIpv4Details();
        if (ipDetails.length === 0) return;
        // Elegir la IP de la misma subred del solicitante si coincide
        const rPrefix = rinfo.address ? rinfo.address.split('.').slice(0, 3).join('.') + '.' : '';
        const chosen = ipDetails.find(i => rPrefix && i.prefix === rPrefix) || ipDetails[0];
        const ipOctets = chosen.address.split('.').map(Number);
        if (ipOctets.length !== 4) return;

        // Construir QNAME codificado
        const nameParts = [];
        for (const lbl of labels) {
          const b = Buffer.from(lbl, 'utf8');
          nameParts.push(Buffer.from([b.length]), b);
        }
        nameParts.push(Buffer.from([0]));
        const encodedName = Buffer.concat(nameParts);

        const header = Buffer.alloc(12);
        header.writeUInt16BE(buf.readUInt16BE(0), 0); // Transaction ID
        header.writeUInt16BE(0x8400, 2); // QR=1, AA=1
        header.writeUInt16BE(0, 4);      // QDCOUNT
        header.writeUInt16BE(1, 6);      // ANCOUNT
        header.writeUInt16BE(0, 8);
        header.writeUInt16BE(0, 10);

        const rrMeta = Buffer.alloc(10);
        rrMeta.writeUInt16BE(1, 0);      // TYPE A
        rrMeta.writeUInt16BE(0x8001, 2); // CLASS IN + cache flush
        rrMeta.writeUInt32BE(30, 4);     // TTL 30s
        rrMeta.writeUInt16BE(4, 8);      // RDLENGTH 4

        const rdata = Buffer.from(ipOctets);
        const packet = Buffer.concat([header, encodedName, rrMeta, rdata]);

        try { mdns.send(packet, 0, packet.length, rinfo.port, rinfo.address, () => {}); } catch (_) {}
        try { mdns.send(packet, 0, packet.length, MDNS_PORT, MDNS_ADDR, () => {}); } catch (_) {}
      } catch (_) {}
    });

    mdns.bind(MDNS_PORT, '0.0.0.0', () => {
      try { mdns.addMembership(MDNS_ADDR); } catch (_) {}
      console.log('🌐 [mDNS] Nombre automático activo en red local: http://nexuspos.local:3008');
    });
  } catch (_) {}
}

function probeMasterHttpNode(hostOrIp, portNum = PORT, timeoutMs = 900) {
  return new Promise((resolve) => {
    const req = http.get({
      hostname: hostOrIp,
      port: portNum,
      path: '/api/ping',
      timeout: timeoutMs
    }, (res) => {
      if (res.statusCode !== 200) {
        res.resume();
        return resolve(null);
      }
      let raw = '';
      res.on('data', c => raw += c);
      res.on('end', () => {
        try {
          const json = JSON.parse(raw);
          if (json && json.status === 'ONLINE') return resolve(json);
        } catch (_) {}
        resolve(null);
      });
    });
    req.on('error', () => resolve(null));
    req.on('timeout', () => { req.destroy(); resolve(null); });
  });
}

function checkTcpPortOpen(ip, portNum = PORT, timeoutMs = 420) {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    let settled = false;
    const finish = (open) => {
      if (settled) return;
      settled = true;
      try { socket.destroy(); } catch (_) {}
      resolve(open);
    };
    socket.setTimeout(timeoutMs);
    socket.once('connect', () => finish(true));
    socket.once('timeout', () => finish(false));
    socket.once('error', () => finish(false));
    try {
      socket.connect(portNum, ip);
    } catch (_) {
      finish(false);
    }
  });
}

async function discoverMasterOnLanNode(hintHost = '', hintIp = '') {
  const localIfaces = getLocalIpv4Details();
  const selfIps = new Set(['127.0.0.1', 'localhost', ...localIfaces.map(i => i.address)]);
  const isSelfPing = (ping, candidateIp) => {
    if (candidateIp && selfIps.has(candidateIp)) return true;
    if (ping && Array.isArray(ping.ips) && ping.ips.some(ip => selfIps.has(ip))) return true;
    return false;
  };

  // 1. Enviar pulso activo UDP 3009 y revisar caché de beacons recibidos
  if (udpDiscoverySocket) {
    const probeMsg = Buffer.from('NEXUS_DISCOVER_MASTER', 'utf8');
    const bcastTargets = new Set(['255.255.255.255', UDP_MULTICAST_ADDR]);
    for (const iface of localIfaces) {
      if (iface.broadcast) bcastTargets.add(iface.broadcast);
    }
    for (const addr of bcastTargets) {
      try { udpDiscoverySocket.send(probeMsg, 0, probeMsg.length, UDP_DISCOVERY_PORT, addr, () => {}); } catch (_) {}
    }
    await new Promise(r => setTimeout(r, 320));
  }

  for (const [ip, info] of Array.from(knownLanMasters.entries())) {
    if (selfIps.has(ip)) continue;
    const ping = await probeMasterHttpNode(ip, info.port || PORT, 800);
    if (ping && !isSelfPing(ping, ip) && (Number(ping.productsCount) > 0 || Number(ping.ticketsCount) > 0 || ping.hasMasterData)) {
      return {
        found: true,
        method: 'UDP_BEACON',
        ip,
        hostPort: `${ip}:${info.port || PORT}`,
        hostname: ping.hostname,
        productsCount: Number(ping.productsCount) || 0,
        ticketsCount: Number(ping.ticketsCount) || 0
      };
    }
  }

  // 2. Probar nombres de host (guardado, Caja-servidor, nexuspos.local) vía DNS nativo del SO
  const hostCandidates = Array.from(new Set([
    hintHost,
    hintHost && !hintHost.endsWith('.local') ? `${hintHost}.local` : '',
    'Caja-servidor',
    'Caja-servidor.local',
    'nexuspos.local'
  ].map(s => String(s || '').trim()).filter(Boolean)));

  for (const h of hostCandidates) {
    const resolvedIp = await new Promise((resolve) => {
      dns.lookup(h, { family: 4 }, (err, address) => resolve(err ? null : address));
    });
    if (resolvedIp && !selfIps.has(resolvedIp)) {
      const ping = await probeMasterHttpNode(resolvedIp, PORT, 900);
      if (ping && !isSelfPing(ping, resolvedIp) && (Number(ping.productsCount) > 0 || Number(ping.ticketsCount) > 0 || ping.hasMasterData)) {
        return {
          found: true,
          method: 'DNS_HOSTNAME',
          ip: resolvedIp,
          hostPort: `${resolvedIp}:${PORT}`,
          hostname: ping.hostname || h,
          productsCount: Number(ping.productsCount) || 0,
          ticketsCount: Number(ping.ticketsCount) || 0
        };
      }
    }
  }

  // 3. Barrido TCP nativo de alta velocidad en todas las subredes /24 (sin límite de sockets de Chromium)
  const prefixes = new Set(localIfaces.map(i => i.prefix));
  const cleanHintIp = String(hintIp || '').replace(/^https?:\/\//i, '').split(':')[0].trim();
  if (/^\d+\.\d+\.\d+\.\d+$/.test(cleanHintIp)) {
    prefixes.add(cleanHintIp.split('.').slice(0, 3).join('.') + '.');
  }
  if (prefixes.size === 0) {
    prefixes.add('192.168.100.');
    prefixes.add('192.168.1.');
    prefixes.add('192.168.0.');
  }

  const foundCandidates = [];
  for (const prefix of prefixes) {
    const ips = [];
    for (let i = 1; i <= 254; i++) {
      const candidate = `${prefix}${i}`;
      if (!selfIps.has(candidate)) ips.push(candidate);
    }

    const BATCH = 85;
    for (let idx = 0; idx < ips.length; idx += BATCH) {
      const slice = ips.slice(idx, idx + BATCH);
      const openIps = (await Promise.all(slice.map(async (ip) => (await checkTcpPortOpen(ip, PORT, 420)) ? ip : null))).filter(Boolean);
      const pings = await Promise.all(openIps.map(async (ip) => {
        const ping = await probeMasterHttpNode(ip, PORT, 900);
        return (ping && !isSelfPing(ping, ip)) ? { ip, ping } : null;
      }));
      for (const p of pings) {
        if (p) foundCandidates.push(p);
      }
      if (foundCandidates.some(c => Number(c.ping.productsCount) > 0 || c.ping.hasMasterData)) {
        break;
      }
    }
  }

  const withData = foundCandidates.filter(c => Number(c.ping.productsCount) > 0 || Number(c.ping.ticketsCount) > 0 || c.ping.hasMasterData);
  if (withData.length > 0) {
    withData.sort((a, b) => (Number(b.ping.productsCount) || 0) - (Number(a.ping.productsCount) || 0));
    const best = withData[0];
    return {
      found: true,
      method: 'TCP_SUBNET_SWEEP',
      ip: best.ip,
      hostPort: `${best.ip}:${PORT}`,
      hostname: best.ping.hostname,
      productsCount: Number(best.ping.productsCount) || 0,
      ticketsCount: Number(best.ping.ticketsCount) || 0
    };
  }

  return { found: false, message: 'No se localizó ninguna Caja 1 Principal activa con catálogo en la red local.' };
}

reconcileUnprocessedRemoteTicketsOnBoot();
startUdpDiscoveryService();
startMdnsResponder();

const server = http.createServer((req, res) => {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }

  const url = req.url.split('?')[0];

  // ==========================================
  // ENDPOINTS DEDICADOS: CONTROL COCA COLA FEMSA
  // ==========================================

  // 1.1 OBTENER DATOS EN VIVO DE COCA COLA FEMSA (CATÁLOGO, VENTAS DEL POS, COMPRAS Y GASTOS)
  if (url === '/api/coca/data') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    try {
      const u = new URL(req.url, 'http://localhost');
      const targetDate = u.searchParams.get('fecha') || 'HOY';
      const { data } = readMasterJSON();

      const allProds = data.products || [];
      const cocaProds = allProds.filter(p => {
        const s = String(p.supplier_id || p.supplier || '').toUpperCase();
        return s.includes('COCA COLA-- FEMSA') || s.includes('FEMSA') || s === '122';
      }).map(p => ({
        id: p.id,
        sku: p.sku,
        name: p.name,
        category: p.category || 'Bebidas',
        supplier: 'COCA COLA-- FEMSA (FOMENTO ECONÓMICO MEXICANO, S.A.B. DE C.V.)',
        cost: Number(p.cost) || 0,
        price: Number(p.price) || 0,
        stock: Number(p.stock) || 0
      }));

      // Determinar rango en milisegundos con zona horaria de México (UTC-6)
      let startMs = 0;
      let endMs = Infinity;
      let fechaKey = targetDate;

      const now = new Date();
      const hoyMexico = now.toLocaleDateString('en-CA', { timeZone: 'America/Mexico_City' }); // YYYY-MM-DD

      if (targetDate === 'HOY' || targetDate === hoyMexico || targetDate === '') {
        fechaKey = hoyMexico;
        startMs = new Date(hoyMexico + 'T00:00:00-06:00').getTime();
        endMs = new Date(hoyMexico + 'T23:59:59.999-06:00').getTime();
      } else if (targetDate === 'ACUMULADO' || targetDate === 'TODO') {
        fechaKey = 'ACUMULADO';
        startMs = 0;
        endMs = Infinity;
      } else if (targetDate.length === 7) {
        // YYYY-MM
        fechaKey = targetDate;
        startMs = new Date(targetDate + '-01T00:00:00-06:00').getTime();
        endMs = new Date(targetDate + '-31T23:59:59.999-06:00').getTime();
      } else {
        // Fecha específica YYYY-MM-DD
        fechaKey = targetDate;
        startMs = new Date(targetDate + 'T00:00:00-06:00').getTime();
        endMs = new Date(targetDate + 'T23:59:59.999-06:00').getTime();
      }

      // Ventas de Coca Cola en el rango especificado
      const tickets = data.tickets || [];
      const ticketsDate = tickets.filter(t => {
        const dStr = t.date || t.fecha;
        if (!dStr) return false;
        const dTime = new Date(dStr).getTime();
        return dTime >= startMs && dTime <= endMs;
      });
      
      let ventasTotal = 0;
      let piezasTotal = 0;
      const ventasDetalle = [];

      ticketsDate.forEach(t => {
        const items = t.items || t.cart || [];
        items.forEach(it => {
          const sup = String(it.supplier_id || it.supplier || '').toUpperCase();
          const matchSku = cocaProds.some(cp => cp.sku === it.sku || (cp.id && cp.id === it.id));
          if (matchSku || sup.includes('COCA COLA-- FEMSA')) {
            const qty = Number(it.cartQty || it.qty || 1);
            const lineTot = Number(it.lineTotal || (Number(it.price || 0) * qty) || 0);
            ventasTotal += lineTot;
            piezasTotal += qty;
            const horaLocal = new Date(t.date || t.fecha).toLocaleTimeString('es-MX', { timeZone: 'America/Mexico_City', hour: '2-digit', minute: '2-digit' });
            ventasDetalle.push({
              folio: t.folio || 'S/F',
              caja: t.caja || 'Caja 1',
              hora: horaLocal,
              sku: it.sku,
              name: it.name,
              qty: qty,
              price: Number(it.price || 0),
              total: lineTot
            });
          }
        });
      });

      // Compras y gastos
      const compras = (data.compras_coca || []).filter(c => {
        if (fechaKey === 'ACUMULADO') return true;
        const cTime = new Date(c.fecha).getTime();
        return cTime >= startMs && cTime <= endMs;
      });

      const gastos = (data.gastos_coca || []).filter(g => {
        if (fechaKey === 'ACUMULADO') return true;
        const gTime = new Date(g.fecha).getTime();
        return gTime >= startMs && gTime <= endMs;
      });

      const efectivoGuardado = data.efectivo_coca && data.efectivo_coca[fechaKey] !== undefined ? data.efectivo_coca[fechaKey] : null;

      const comprasTotal = compras.reduce((acc, c) => acc + (Number(c.monto) || 0), 0);
      const gastosTotal = gastos.reduce((acc, g) => acc + (Number(g.total) || 0), 0);

      // Flujo de caja a favor: Ventas menos compras menos gastos
      const efectivoDisponible = ventasTotal - comprasTotal - gastosTotal;

      return res.end(JSON.stringify({
        success: true,
        fecha: fechaKey,
        hoyLocal: hoyMexico,
        productos: cocaProds,
        totalProductos: cocaProds.length,
        ventas: {
          total: ventasTotal,
          piezas: piezasTotal,
          detalle: ventasDetalle
        },
        compras: {
          total: comprasTotal,
          lista: compras
        },
        gastos: {
          total: gastosTotal,
          lista: gastos
        },
        efectivoFisico: efectivoGuardado,
        efectivoDisponible: efectivoDisponible
      }));
    } catch(err) {
      console.error('Error en /api/coca/data:', err);
      return res.end(JSON.stringify({ success: false, error: err.message }));
    }
  }

  // 1.2 REGISTRAR COMPRA DE COCA COLA EN LA BASE DE DATOS MAESTRA
  if (url === '/api/coca/guardar-compra') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const { data } = readMasterJSON();
        if (!data.compras_coca) data.compras_coca = [];

        const compraItem = {
          id: Date.now(),
          fecha: payload.fecha || new Date().toISOString(),
          folioFactura: payload.folioFactura || 'COMPRA-' + Date.now(),
          proveedor: 'COCA COLA-- FEMSA (FOMENTO ECONÓMICO MEXICANO, S.A.B. DE C.V.)',
          monto: Number(payload.monto) || 0,
          detalle: payload.detalle || 'Compra camión Coca-Cola',
          items: payload.items || []
        };

        data.compras_coca.push(compraItem);

        // Si se especificaron productos comprados, sumar al stock en data.products y kardex
        if (Array.isArray(payload.items) && payload.items.length > 0) {
          if (!data.kardex) data.kardex = [];
          payload.items.forEach(it => {
            const prod = (data.products || []).find(p => p.sku === it.sku);
            if (prod) {
              const oldSt = prod.stock || 0;
              const addQty = Number(it.qty || it.cantidad || 0);
              prod.stock = oldSt + addQty;
              data.kardex.push({
                fecha: compraItem.fecha,
                sku: prod.sku,
                productName: prod.name,
                tipo: 'ENTRADA',
                detalles: `COMPRA CAMIÓN COCA-COLA #${compraItem.folioFactura}`,
                cantidad: addQty,
                folio: `COM-${compraItem.folioFactura}`,
                usuario: 'CONTROL COCA',
                caja: 'MÓVIL',
                stockAnterior: oldSt,
                stockNuevo: prod.stock,
                precioVenta: prod.price,
                total: (it.cost || prod.cost) * addQty,
                proveedor: compraItem.proveedor
              });
            }
          });
        }

        saveMasterJSON(data);
        console.log(`📦 [COCA 3008] Compra registrada: $${compraItem.monto} (${compraItem.folioFactura})`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: true, compra: compraItem }));
      } catch(e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 1.3 REGISTRAR GASTO EN EFECTIVO DE COCA COLA
  if (url === '/api/coca/guardar-gasto') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const { data } = readMasterJSON();
        if (!data.gastos_coca) data.gastos_coca = [];

        const gastoItem = {
          id: Date.now(),
          fecha: payload.fecha || new Date().toISOString(),
          concepto: payload.concepto || 'GASTO DIVERSO',
          detalle: payload.detalle || '',
          total: Number(payload.total) || 0
        };

        data.gastos_coca.push(gastoItem);
        saveMasterJSON(data);
        console.log(`💸 [COCA 3008] Gasto registrado: $${gastoItem.total} - ${gastoItem.concepto}`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: true, gasto: gastoItem }));
      } catch(e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 1.3.1 BORRAR COMPRA
  if (url === '/api/coca/borrar-compra') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const { data } = readMasterJSON();
        if (data.compras_coca) {
          data.compras_coca = data.compras_coca.filter(c => c.id != payload.id);
          saveMasterJSON(data);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: true }));
      } catch(e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 1.3.2 BORRAR GASTO
  if (url === '/api/coca/borrar-gasto') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const { data } = readMasterJSON();
        if (data.gastos_coca) {
          data.gastos_coca = data.gastos_coca.filter(g => g.id != payload.id);
          saveMasterJSON(data);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: true }));
      } catch(e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 1.4 GUARDAR CONTEO DE EFECTIVO FÍSICO
  if (url === '/api/coca/guardar-efectivo') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const { data } = readMasterJSON();
        if (!data.efectivo_coca) data.efectivo_coca = {};
        const f = payload.fecha || new Date().toISOString().slice(0, 10);
        data.efectivo_coca[f] = Number(payload.monto) || 0;
        saveMasterJSON(data);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: true, fecha: f, monto: data.efectivo_coca[f] }));
      } catch(e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 1.5 ACTUALIZAR STOCK DIRECTO DE PRODUCTO(S) DE COCA COLA EN MASTER DB
  if (url === '/api/coca/actualizar-stock') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const { data } = readMasterJSON();
        const prods = data.products || [];
        let updatedCount = 0;

        const itemsToUpdate = Array.isArray(payload) ? payload : [payload];
        itemsToUpdate.forEach(item => {
          const prod = prods.find(p => p.sku === item.sku || (item.id && p.id === item.id));
          if (prod) {
            prod.stock = Number(item.stock) || 0;
            if (item.cost !== undefined && Number(item.cost) > 0) prod.cost = Number(item.cost);
            if (item.price !== undefined && Number(item.price) > 0) prod.price = Number(item.price);
            updatedCount++;
          }
        });

        saveMasterJSON(data);
        console.log(`🔄 [COCA 3008] Stock actualizado para ${updatedCount} productos Coca Cola.`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: true, updatedCount }));
      } catch(e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 1. DESCARGA DE CATÁLOGO MAESTRO PARA EL CELULAR
  if (url === '/api/get-master-db') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const prods = getMasterProducts();
    console.log(`📱 [SYNC 3008] Celular solicitó catálogo -> Enviando ${prods.length} productos.`);
    return res.end(JSON.stringify(prods));
  }

  // 2. GUARDADO DE BASE DE DATOS MAESTRA DESDE EL PUNTO DE VENTA PC
  if (url === '/api/save-master-db' || url === '/api/backup') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const payload = JSON.parse(body);
        const { data: currentData } = readMasterJSON();
        const clientLastEventId = Number(payload.lastSyncedEventId) || 0;

        const extractDayKey = (rawDate) => {
          const s = String(rawDate || '').trim();
          if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10);
          const m = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
          if (m) return `${m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`;
          return s.slice(0, 10);
        };

        // 1. Merge de Tickets: Clave única por UUID id, o (caja + folio + día)
        const existingTickets = Array.isArray(currentData.tickets) ? currentData.tickets : [];
        const incomingTickets = payload.tickets || (payload.collections && payload.collections.tickets) || [];
        const ticketMap = new Map();
        const makeTicketKey = (t) => {
          if (t && t.id) return `ID_${String(t.id)}`;
          return `${String((t && t.caja) || 'CAJA').toUpperCase()}_${t && t.folio}_${extractDayKey(t && (t.date || t.fecha))}`;
        };
        existingTickets.forEach(t => { if (t) ticketMap.set(makeTicketKey(t), t); });
        incomingTickets.forEach(t => {
          if (!t) return;
          const key = makeTicketKey(t);
          const prev = ticketMap.get(key);
          ticketMap.set(key, prev ? { ...prev, ...t, stockReconciled: prev.stockReconciled || t.stockReconciled } : t);
        });
        const mergedTickets = Array.from(ticketMap.values());

        // 2. Merge de Kardex sin duplicar registros entre Dexie local y /api/sync-*
        const existingKardex = Array.isArray(currentData.kardex) ? currentData.kardex : [];
        const incomingKardex = payload.kardex || (payload.collections && payload.collections.kardex) || [];
        const kardexKeySet = new Set();
        const mergedKardex = [];
        const makeKardexKey = (k) => {
          const skuUp = String((k && k.sku) || '').trim().toUpperCase();
          const tipoUp = String((k && k.tipo) || '').trim().toUpperCase();
          const qtyNum = Number((k && k.cantidad) || 0);
          if (k && k.syncUid) {
            return `UID_${k.syncUid}_${skuUp}_${tipoUp}_${qtyNum}`;
          }
          const cajaUp = String((k && k.caja) || 'CAJA 1 - PRINCIPAL').trim().toUpperCase();
          const normFolio = String((k && k.folio) || '').trim().replace(/^VTA-/i, '').toUpperCase();
          const dayKey = extractDayKey(k && k.fecha);
          if (normFolio) {
            return `FOL_${cajaUp}_${normFolio}_${skuUp}_${tipoUp}_${qtyNum}_${dayKey}`;
          }
          if (k && k.id) return `ID_${cajaUp}_${k.id}`;
          return `RAW_${cajaUp}_${skuUp}_${tipoUp}_${qtyNum}_${k && k.fecha}`;
        };

        existingKardex.forEach(k => {
          if (k) {
            const key = makeKardexKey(k);
            if (!kardexKeySet.has(key)) {
              kardexKeySet.add(key);
              mergedKardex.push(k);
            }
          }
        });
        incomingKardex.forEach(k => {
          if (k) {
            const key = makeKardexKey(k);
            if (!kardexKeySet.has(key)) {
              kardexKeySet.add(key);
              mergedKardex.push(k);
            }
          }
        });

        // 3. Merge de Compras multi-caja
        const existingCompras = Array.isArray(currentData.compras) ? currentData.compras : [];
        const incomingCompras = payload.compras || (payload.collections && payload.collections.compras) || [];
        const comprasMap = new Map();
        existingCompras.forEach(c => { if (c) comprasMap.set(String(c.folio || c.id || Math.random()), c); });
        incomingCompras.forEach(c => { if (c) comprasMap.set(String(c.folio || c.id || Math.random()), c); });
        const mergedCompras = Array.from(comprasMap.values());

        // 4. Merge de Productos protegiendo descuentos remotos recientes y altas hechas en otras cajas
        const currentProducts = Array.isArray(currentData) ? currentData : (currentData.products || []);
        const incomingProducts = payload.products || (payload.collections && payload.collections.products) || (Array.isArray(payload) ? payload : []);
        const nowTs = Date.now();
        const incomingSkuSet = new Set();

        const mergedProducts = incomingProducts.map(inProd => {
          const skuKey = String(inProd.sku || '').trim().toLowerCase();
          if (skuKey) incomingSkuSet.add(skuKey);
          let finalStock = inProd.stock !== undefined ? Number(inProd.stock) : 0;

          // Si hubo una venta/movimiento remoto hace menos de 35s y Caja 1 aún no procesaba el último evento, respetar el stock fresco del servidor
          const touch = skuKey ? recentProductTouchMap.get(skuKey) : null;
          if (touch && (nowTs - touch.ts < 35000) && clientLastEventId < syncEventCounter) {
            finalStock = touch.stock;
          }

          return {
            ...inProd,
            stock: finalStock
          };
        });

        // Conservar productos dados de alta desde Cajas 2-10 o Celular que aún no estaban en el snapshot entrante
        currentProducts.forEach(cp => {
          const skuKey = String((cp && cp.sku) || '').trim().toLowerCase();
          if (skuKey && !incomingSkuSet.has(skuKey) && cp.status !== 'ELIMINADO') {
            incomingSkuSet.add(skuKey);
            mergedProducts.push(cp);
          }
        });

        const mergedData = {
          ...(Array.isArray(currentData) ? {} : currentData),
          ...payload,
          products: mergedProducts,
          tickets: mergedTickets,
          kardex: mergedKardex,
          compras: mergedCompras
        };

        saveMasterJSON(mergedData);
        const count = mergedProducts.length;
        if (payload.notifyCatalogUpdate) {
          broadcastSyncEvent('CATALOG_UPDATE', { count, timestamp: Date.now() }, 'CATALOG-SYNC', 'CAJA 1 - PRINCIPAL');
        }
        console.log(`💻 [SYNC 3008] BD maestra actualizada con merge multi-caja -> ${count} productos, ${mergedTickets.length} tickets, ${mergedKardex.length} kardex.`);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, count, latestEventId: syncEventCounter, message: 'Base de datos maestra actualizada con merge multi-terminal' }));
      } catch(e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 3. SINCRONIZACIÓN DE VENTAS REALIZADAS EN TERMINALES SECUNDARIAS (CAJAS 2-10) O APP MÓVIL
  if (url === '/api/sync-sale') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const sale = JSON.parse(body);
        const rawFolio = sale.folio || ('MOV-' + Math.floor(100000 + Math.random() * 900000));
        sale.folio = rawFolio;
        const saleCaja = sale.caja || 'CAJA MÓVIL (CELULAR)';
        const saleUsuario = sale.cajero || sale.usuario || 'CAJERO';
        const saleDateIso = sale.date || new Date().toISOString();
        const saleDayPrefix = String(saleDateIso).slice(0, 10);
        const syncUid = String(sale.eventUid || sale.id || `${saleCaja}_${rawFolio}_${saleDayPrefix}`);
        const kardexFolio = String(rawFolio).startsWith('VTA-') ? rawFolio : `VTA-${rawFolio}`;

        const { data } = readMasterJSON();
        let prodsList = [];
        if (Array.isArray(data)) prodsList = data;
        else if (data.products) prodsList = data.products;
        else if (data.collections && data.collections.products) prodsList = data.collections.products;

        const cartItems = typeof sale.items === 'string' ? JSON.parse(sale.items) : (sale.cart || sale.items || []);
        const normalizedCartItems = [];

        if (!data.kardex) data.kardex = [];
        if (!data.tickets) data.tickets = [];

        // Idempotencia exacta por UUID / syncUid (NUNCA confunde tickets de días distintos aunque coincida el folio corto)
        const alreadyInTickets = data.tickets.some(t => {
          if (!t) return false;
          if (sale.id && t.id) return String(t.id) === String(sale.id);
          return String(t.folio) === String(rawFolio) &&
            String(t.caja || '').toUpperCase() === String(saleCaja).toUpperCase() &&
            String(t.date || t.fecha || '').slice(0, 10) === saleDayPrefix;
        });

        const alreadyInKardex = data.kardex.some(k => {
          if (!k) return false;
          if (k.syncUid && String(k.syncUid) === syncUid) return true;
          if (sale.id) return false; // Si el ticket trae UUID y ningún kardex tiene ese syncUid, es venta nueva
          return (k.folio === kardexFolio || k.folio === rawFolio) &&
            String(k.caja || '').toUpperCase() === String(saleCaja).toUpperCase() &&
            String(k.fecha || '').slice(0, 10) === saleDayPrefix;
        });

        const isFromPrincipal = String(saleCaja).toUpperCase().includes('PRINCIPAL') || String(saleCaja).trim().toUpperCase() === 'CAJA 1';

        // Si hubo auto-conversión de Caja Padre -> Piezas Hijo en la terminal remota, aplicarla primero
        const parentConversions = Array.isArray(sale.parentConversions) ? sale.parentConversions : [];
        if (!alreadyInKardex && !isFromPrincipal && parentConversions.length > 0) {
          parentConversions.forEach(conv => {
            const parentProd = findProductInMasterList(prodsList, { sku: conv.parentSku, name: conv.parentName });
            const childProd = findProductInMasterList(prodsList, { sku: conv.childSku, name: conv.childName });
            const boxesBroken = Number(conv.boxesBroken) || 0;
            const addedPieces = Number(conv.addedPieces) || 0;
            if (parentProd && boxesBroken > 0) {
              const pOld = Number(parentProd.stock) || 0;
              parentProd.stock = pOld - boxesBroken;
              markProductTouchedRemotely(parentProd.sku, parentProd.stock);
              data.kardex.push({
                syncUid: `${syncUid}_CONV_OUT`,
                fecha: saleDateIso,
                sku: parentProd.sku,
                productName: parentProd.name,
                tipo: 'SALIDA',
                detalles: `Se abrieron ${boxesBroken} caja(s) para ${conv.childName || ''} en ${saleCaja}`,
                cantidad: boxesBroken,
                folio: `AUTO-CONV-${rawFolio}`,
                usuario: saleUsuario,
                caja: saleCaja,
                stockAnterior: pOld,
                stockNuevo: parentProd.stock,
                costo: Number(parentProd.cost) || 0,
                precio: Number(parentProd.price) || 0,
                total: (Number(parentProd.cost) || 0) * boxesBroken,
                proveedor: `AUTO-CONVERSIÓN → ${conv.childName || ''}`
              });
            }
            if (childProd && addedPieces > 0) {
              const cOld = Number(childProd.stock) || 0;
              childProd.stock = cOld + addedPieces;
              markProductTouchedRemotely(childProd.sku, childProd.stock);
              data.kardex.push({
                syncUid: `${syncUid}_CONV_IN`,
                fecha: saleDateIso,
                sku: childProd.sku,
                productName: childProd.name,
                tipo: 'ENTRADA',
                detalles: `Conversión desde caja padre (${conv.parentName || ''}) en ${saleCaja}`,
                cantidad: addedPieces,
                folio: `AUTO-CONV-${rawFolio}`,
                usuario: saleUsuario,
                caja: saleCaja,
                stockAnterior: cOld,
                stockNuevo: childProd.stock,
                costo: Number(childProd.cost) || 0,
                precio: Number(childProd.price) || 0,
                total: (Number(childProd.cost) || 0) * addedPieces,
                proveedor: `AUTO-CONVERSIÓN (${conv.parentName || ''})`
              });
            }
          });
        }

        // Descontar stock y registrar en Kardex solo si no se había procesado antes
        cartItems.forEach(item => {
          const isVirtualService = Number(item.id) < 0;
          const prod = isVirtualService ? null : findProductInMasterList(prodsList, item);

          const oldStock = prod ? (Number(prod.stock) || 0) : 0;
          const qty = Number(item.cartQty || item.qty || item.cantidad || 1);
          const price = Number(item.price || (prod ? prod.price : 0));
          const lineTot = Number(item.lineTotal !== undefined ? item.lineTotal : (item.total !== undefined ? item.total : price * qty));
          const sku = prod ? prod.sku : String(item.sku || item.barcode || item.cod || 'N/A');
          const name = prod ? prod.name : String(item.name || item.productName || 'PRODUCTO POS');
          const cost = Number(item.cost !== undefined ? item.cost : (prod ? prod.cost : 0));
          const supplier = String(prod ? (prod.supplier || prod.proveedor || prod.supplier_id || 'VENTA POS') : (item.supplier || item.supplier_id || 'VENTA POS'));

          if (!alreadyInKardex && !isVirtualService) {
            const newStock = isFromPrincipal && item.resultingStock !== undefined
              ? Number(item.resultingStock)
              : (oldStock - qty);
            if (prod) {
              prod.stock = newStock;
              if (!isFromPrincipal) markProductTouchedRemotely(prod.sku, newStock);
            }

            data.kardex.push({
              syncUid,
              fecha: saleDateIso,
              sku: sku,
              productName: name,
              tipo: 'SALIDA',
              detalles: `VENTA DESDE ${saleCaja} (FOLIO #${rawFolio})`,
              cantidad: qty,
              folio: kardexFolio,
              usuario: saleUsuario,
              caja: saleCaja,
              stockAnterior: oldStock,
              stockNuevo: newStock,
              costo: cost,
              costoUnitario: cost,
              precio: price,
              precioVenta: price,
              total: lineTot,
              proveedor: supplier
            });
          }

          normalizedCartItems.push({
            ...item,
            id: prod ? prod.id : item.id,
            sku: sku,
            barcode: sku,
            name: name,
            cartQty: qty,
            qty: qty,
            price: price,
            cost: cost,
            lineTotal: lineTot,
            total: lineTot,
            supplier: supplier,
            oldStock: oldStock,
            resultingStock: prod ? prod.stock : (oldStock - qty)
          });
        });

        sale.items = normalizedCartItems;
        sale.syncUid = syncUid;
        sale.synced = true;
        sale.stockReconciled = true;

        if (!alreadyInTickets) {
          data.tickets.push(sale);
        } else {
          const tIdx = data.tickets.findIndex(t => {
            if (!t) return false;
            if (sale.id && t.id) return String(t.id) === String(sale.id);
            return String(t.folio) === String(rawFolio) &&
              String(t.caja || '').toUpperCase() === String(saleCaja).toUpperCase() &&
              String(t.date || t.fecha || '').slice(0, 10) === saleDayPrefix;
          });
          if (tIdx >= 0) data.tickets[tIdx] = sale;
        }

        saveMasterJSON(data);

        if (!alreadyInKardex) {
          broadcastSyncEvent('SALE', sale, rawFolio, saleCaja);
          console.log(`⚡ [SYNC 3008] Venta #${rawFolio} (${syncUid}) procesada y stock descontado en Maestro (${saleCaja}).`);
        } else {
          console.log(`⚡ [SYNC 3008] Venta #${rawFolio} (${syncUid}) ya existía (idempotente). Confirmada.`);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, folio: rawFolio, syncUid, message: 'Venta sincronizada y stock descontado en Maestro' }));
      } catch(e) {
        console.error('Error en /api/sync-sale:', e);
        if (!res.headersSent) {
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: false, error: e.message }));
        }
      }
    });
    return;
  }

  // 4.1 SINCRONIZACIÓN DE MOVIMIENTOS DE INVENTARIO (ENTRADAS, COMPRAS, MERMAS, DEVOLUCIONES A PROVEEDOR, ALTA/AJUSTE DE CATÁLOGO)
  if (url === '/api/sync-movement' || url === '/api/sync-kardex') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const mov = JSON.parse(body);
        const folio = mov.folio || ('MOV-' + Math.floor(100000 + Math.random() * 900000));
        mov.folio = folio;
        const tipo = (mov.tipo || 'ENTRADA').toUpperCase();
        const sourceCaja = mov.caja || 'DESCONOCIDO';
        const usuario = mov.usuario || mov.user || 'ADMINISTRADOR';
        const proveedor = mov.proveedor || mov.provider || 'PROVEEDOR GENERAL';
        const movDate = mov.date || new Date().toISOString();
        const syncUid = String(mov.eventUid || `${sourceCaja}_${folio}`);
        mov.syncUid = syncUid;
        mov.date = movDate;

        const { data } = readMasterJSON();
        let prodsList = [];
        if (Array.isArray(data)) prodsList = data;
        else if (data.products) prodsList = data.products;
        else if (data.collections && data.collections.products) prodsList = data.collections.products;

        if (!data.kardex) data.kardex = [];
        const alreadyInKardex = data.kardex.some(k =>
          k && ((k.syncUid && String(k.syncUid) === syncUid) || (k.folio === folio && String(k.caja || '').toUpperCase() === String(sourceCaja).toUpperCase()))
        );

        const items = mov.items || [];
        const updatedProducts = [];

        items.forEach(item => {
          let prod = findProductInMasterList(prodsList, item);

          const qty = Number(item.qty !== undefined ? item.qty : (item.entradaQty !== undefined ? item.entradaQty : (item.cantidad !== undefined ? item.cantidad : 0)));
          const cost = Number(item.cost !== undefined ? item.cost : (prod ? prod.cost : 0));
          const price = Number(item.price !== undefined ? item.price : (prod ? prod.price : 0));

          if (!prod && (tipo === 'ENTRADA' || tipo === 'ALTA_PRODUCTO' || tipo === 'CORRECCION_STOCK')) {
            const initStock = item.newStock !== undefined ? Number(item.newStock) : qty;
            prod = {
              ...(item.fullProduct || {}),
              id: item.id || Date.now() + Math.floor(Math.random() * 1000),
              sku: item.sku || ('SKU-' + Date.now().toString().slice(-6)),
              name: item.name || 'PRODUCTO NUEVO',
              category: item.category || (item.fullProduct && item.fullProduct.category) || 'General',
              price: price,
              cost: cost,
              stock: initStock,
              supplier: proveedor,
              supplier_id: (item.fullProduct && item.fullProduct.supplier_id) || proveedor,
              ieps: Number(item.ieps) || 0,
              iva: Number(item.iva) || 0,
              status: 'ACTIVO'
            };
            prodsList.push(prod);
            if (data.products && Array.isArray(data.products) && data.products !== prodsList) data.products.push(prod);
            markProductTouchedRemotely(prod.sku, prod.stock);

            item.oldStock = 0;
            item.resultingStock = initStock;
            item.fullProduct = prod;

            if (!alreadyInKardex) {
              data.kardex.push({
                syncUid,
                fecha: movDate,
                sku: prod.sku,
                productName: prod.name,
                tipo: tipo === 'ALTA_PRODUCTO' ? 'ENTRADA' : tipo,
                detalles: mov.detalles || `${tipo} DESDE ${sourceCaja} (FOLIO #${folio})`,
                cantidad: Math.abs(initStock),
                costo: cost,
                costoUnitario: cost,
                precio: price,
                precioVenta: price,
                total: (cost > 0 ? cost : price) * Math.abs(initStock),
                folio: folio,
                usuario: usuario,
                caja: sourceCaja,
                stockAnterior: 0,
                stockNuevo: initStock,
                proveedor: proveedor
              });
            }
            updatedProducts.push(prod);
            return;
          }

          if (prod) {
            const oldStock = Number(prod.stock) || 0;
            let newStock = oldStock;
            if (item.newStock !== undefined) {
              newStock = Number(item.newStock);
            } else {
              const isSubtract = tipo === 'MERMA' || tipo === 'DEVOLUCION' || tipo === 'SALIDA' || tipo === 'BAJA_PRODUCTO';
              const delta = isSubtract ? -qty : qty;
              newStock = oldStock + delta;
            }
            const actualQty = item.newStock !== undefined ? Math.abs(newStock - oldStock) : qty;

            if (!alreadyInKardex) {
              prod.stock = newStock;
              markProductTouchedRemotely(prod.sku, newStock);
            }
            if (item.fullProduct && typeof item.fullProduct === 'object') {
              Object.assign(prod, { ...item.fullProduct, id: prod.id, stock: prod.stock });
            } else {
              if (cost > 0) prod.cost = cost;
              if (price > 0) prod.price = price;
              if (item.name) prod.name = item.name;
              if (item.ieps !== undefined) prod.ieps = Number(item.ieps);
              if (item.iva !== undefined) prod.iva = Number(item.iva);
            }

            item.oldStock = oldStock;
            item.resultingStock = prod.stock;
            item.fullProduct = prod;

            const kardexTipo = (tipo === 'CORRECCION_STOCK')
              ? ((newStock - oldStock) >= 0 ? 'ENTRADA' : 'MERMA')
              : (tipo === 'ALTA_PRODUCTO' ? 'ENTRADA' : tipo);

            if (!alreadyInKardex && (actualQty > 0 || tipo !== 'CORRECCION_STOCK')) {
              data.kardex.push({
                syncUid,
                fecha: movDate,
                sku: prod.sku,
                productName: prod.name,
                tipo: kardexTipo,
                detalles: mov.detalles || `${tipo} DESDE ${sourceCaja} (FOLIO #${folio})`,
                cantidad: actualQty,
                costo: cost,
                costoUnitario: cost,
                precio: price,
                precioVenta: price,
                total: (cost > 0 ? cost : price) * actualQty,
                folio: folio,
                usuario: usuario,
                caja: sourceCaja,
                stockAnterior: oldStock,
                stockNuevo: newStock,
                proveedor: proveedor
              });
            }
            updatedProducts.push(prod);
          }
        });

        if (tipo === 'ENTRADA' && !mov.skipCompraRecord) {
          if (!data.compras) data.compras = [];
          if (!data.compras.some(c => c && c.folio === folio)) {
            data.compras.push({
              folio: folio,
              date: movDate,
              provider: proveedor,
              items: items,
              total: mov.total || items.reduce((acc, it) => acc + ((Number(it.cost) || Number(it.price) || 0) * (Number(it.qty) || 1)), 0),
              caja: sourceCaja,
              usuario: usuario,
              status: 'COMPRA'
            });
          }
        }

        saveMasterJSON(data);

        if (!alreadyInKardex) {
          broadcastSyncEvent('MOVEMENT', mov, folio, sourceCaja);
          console.log(`📦 [SYNC 3008] Movimiento ${tipo} #${folio} aplicado en Maestro (${updatedProducts.length} productos actualizados desde ${sourceCaja}).`);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: true,
          folio,
          syncUid,
          updatedCount: updatedProducts.length,
          message: `Movimiento ${tipo} sincronizado exitosamente con Servidor Maestro`
        }));
      } catch(e) {
        console.error('Error en /api/sync-movement:', e);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 4.1.2 SINCRONIZACIÓN DE ALTA / EDICIÓN / BAJA DE PRODUCTO EN CATÁLOGO DESDE CUALQUIER CAJA O CELULAR
  if (url === '/api/sync-product') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const reqData = JSON.parse(body);
        const action = (reqData.action || 'UPSERT').toUpperCase(); // UPSERT | DELETE
        const prodPayload = reqData.product || {};
        const sourceCaja = reqData.caja || 'CAJA REMOTA';
        const usuario = reqData.usuario || 'ADMINISTRADOR';
        const folio = reqData.folio || (`CAT-${Date.now().toString().slice(-6)}`);
        const syncUid = String(reqData.eventUid || `${sourceCaja}_${folio}`);
        const opDate = reqData.date || new Date().toISOString();

        const { data } = readMasterJSON();
        let prodsList = Array.isArray(data) ? data : (data.products || []);
        if (!Array.isArray(data) && !data.products) data.products = prodsList;
        if (!data.kardex) data.kardex = [];

        const alreadyProcessed = data.kardex.some(k => k && k.syncUid && String(k.syncUid) === syncUid);
        let existing = findProductInMasterList(prodsList, prodPayload);

        if (action === 'DELETE') {
          if (existing) {
            const oldStock = Number(existing.stock) || 0;
            const idx = prodsList.indexOf(existing);
            if (idx >= 0) prodsList.splice(idx, 1);
            if (!alreadyProcessed) {
              data.kardex.push({
                syncUid,
                fecha: opDate,
                sku: existing.sku,
                productName: `${existing.name} (BAJA DE CATÁLOGO)`,
                tipo: 'MERMA',
                detalles: `Producto eliminado del catálogo en ${sourceCaja}`,
                cantidad: Math.abs(oldStock),
                costo: Number(existing.cost) || 0,
                precio: Number(existing.price) || 0,
                total: Math.abs(oldStock) * (Number(existing.cost) || 0),
                folio,
                usuario,
                caja: sourceCaja,
                stockAnterior: oldStock,
                stockNuevo: 0,
                proveedor: 'BAJA EN CATÁLOGO'
              });
            }
          }
          saveMasterJSON(data);
          broadcastSyncEvent('PRODUCT_DELETE', { ...reqData, syncUid, folio, date: opDate }, folio, sourceCaja);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ success: true, folio, syncUid }));
        }

        // UPSERT
        const newStock = Number(prodPayload.stock) || 0;
        let oldStock = 0;
        let isNew = false;

        if (existing) {
          oldStock = Number(existing.stock) || 0;
          Object.assign(existing, {
            ...prodPayload,
            id: existing.id || prodPayload.id,
            stock: alreadyProcessed ? existing.stock : newStock
          });
          markProductTouchedRemotely(existing.sku, existing.stock);
        } else {
          isNew = true;
          existing = {
            ...prodPayload,
            id: prodPayload.id || (Date.now() + Math.floor(Math.random() * 1000)),
            stock: newStock,
            status: prodPayload.status || 'ACTIVO'
          };
          prodsList.push(existing);
          markProductTouchedRemotely(existing.sku, newStock);
        }

        const diff = newStock - oldStock;
        if (!alreadyProcessed && ((isNew && newStock !== 0) || (!isNew && diff !== 0))) {
          data.kardex.push({
            syncUid,
            fecha: opDate,
            sku: existing.sku,
            productName: existing.name,
            tipo: isNew ? 'ENTRADA' : (diff > 0 ? 'ENTRADA' : 'MERMA'),
            detalles: isNew
              ? `Alta de producto nuevo en ${sourceCaja} con stock inicial (${newStock})`
              : `Ajuste manual de stock en ${sourceCaja} (${oldStock} → ${newStock})`,
            cantidad: Math.abs(isNew ? newStock : diff),
            costo: Number(existing.cost) || 0,
            costoUnitario: Number(existing.cost) || 0,
            precio: Number(existing.price) || 0,
            precioVenta: Number(existing.price) || 0,
            total: Math.abs(isNew ? newStock : diff) * (Number(existing.cost) || 0),
            folio,
            usuario,
            caja: sourceCaja,
            stockAnterior: oldStock,
            stockNuevo: newStock,
            proveedor: isNew ? 'ALTA DE PRODUCTO NUEVO' : 'EDICIÓN MANUAL EN CATÁLOGO'
          });
        }

        saveMasterJSON(data);
        broadcastSyncEvent('PRODUCT_UPSERT', {
          ...reqData,
          syncUid,
          folio,
          date: opDate,
          isNew,
          oldStock,
          newStock: existing.stock,
          product: existing
        }, folio, sourceCaja);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: true, folio, syncUid, product: existing }));
      } catch (e) {
        console.error('Error en /api/sync-product:', e);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        return res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 4.2 SINCRONIZACIÓN DE DEVOLUCIONES DE VENTAS / CANCELACIONES
  if (url === '/api/sync-return') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const ret = JSON.parse(body);
        const ticketFolio = ret.ticketFolio || ret.folio || 'N/A';
        const sourceCaja = ret.caja || 'DESCONOCIDO';
        const usuario = ret.usuario || 'ADMINISTRADOR';
        const retDate = ret.date || new Date().toISOString();
        const folio = ret.returnFolio || `DEV-${ticketFolio}`;
        const syncUid = String(ret.eventUid || `RET_${sourceCaja}_${ticketFolio}_${retDate.slice(0, 19)}`);
        const items = ret.items || [];

        const { data } = readMasterJSON();
        let prodsList = [];
        if (Array.isArray(data)) prodsList = data;
        else if (data.products) prodsList = data.products;
        else if (data.collections && data.collections.products) prodsList = data.collections.products;

        if (!data.kardex) data.kardex = [];
        const alreadyInKardex = data.kardex.some(k => k && k.syncUid && String(k.syncUid) === syncUid);

        let totalDevuelto = 0;
        items.forEach(item => {
          const prod = findProductInMasterList(prodsList, item);
          const qty = Number(item.returnedQty || item.qty || 1);
          const price = Number(item.price || (prod ? prod.price : 0));
          totalDevuelto += qty * price;

          const oldStock = prod ? (Number(prod.stock) || 0) : 0;
          const newStock = alreadyInKardex ? oldStock : (oldStock + qty);

          if (prod && !alreadyInKardex) {
            prod.stock = newStock;
            markProductTouchedRemotely(prod.sku, newStock);
          }
          item.oldStock = oldStock;
          item.resultingStock = prod ? prod.stock : newStock;

          if (!alreadyInKardex) {
            data.kardex.push({
              syncUid,
              fecha: retDate,
              sku: prod ? prod.sku : String(item.sku || 'N/A'),
              productName: `${prod ? prod.name : (item.name || 'PRODUCTO')} (DEVOLUCIÓN TICKET #${ticketFolio})`,
              tipo: 'DEVOLUCION',
              detalles: `Devolución ${ret.esTotal ? 'total' : 'parcial'} de cliente desde ${sourceCaja} (Ticket #${ticketFolio})`,
              cantidad: qty,
              costo: prod ? (prod.cost || 0) : 0,
              costoUnitario: prod ? (prod.cost || 0) : 0,
              precio: price,
              precioVenta: price,
              total: qty * price,
              folio: folio,
              usuario: usuario,
              caja: sourceCaja,
              stockAnterior: oldStock,
              stockNuevo: newStock,
              proveedor: 'DEVOLUCIÓN DE CLIENTE'
            });
          }
        });

        if (!alreadyInKardex && data.tickets && Array.isArray(data.tickets)) {
          const t = data.tickets.find(tk =>
            tk && ((ret.ticketId && String(tk.id) === String(ret.ticketId)) || String(tk.folio) === String(ticketFolio))
          );
          if (t) {
            if (Array.isArray(t.items)) {
              items.forEach(retIt => {
                const matchIt = t.items.find(ti => String(ti.sku || ti.barcode || '') === String(retIt.sku || ''));
                if (matchIt) {
                  matchIt.returnedQty = (Number(matchIt.returnedQty) || 0) + (Number(retIt.qty || retIt.returnedQty) || 0);
                }
              });
              const todoDev = t.items.every(i => (Number(i.returnedQty) || 0) >= (Number(i.cartQty || i.qty) || 0));
              t.status = (ret.esTotal || todoDev) ? 'DEVUELTO' : 'DEV. PARCIAL';
            } else {
              t.status = ret.esTotal ? 'DEVUELTO' : 'DEV. PARCIAL';
            }
            t.total = Math.max(0, (Number(t.total) || 0) - totalDevuelto);
          }
        }

        ret.syncUid = syncUid;
        ret.date = retDate;
        ret.returnFolio = folio;
        saveMasterJSON(data);

        if (!alreadyInKardex) {
          broadcastSyncEvent('RETURN', ret, folio, sourceCaja);
          console.log(`🔄 [SYNC 3008] Devolución Ticket #${ticketFolio} (${syncUid}) aplicada en Maestro (+stock reintegrado desde ${sourceCaja}).`);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, syncUid, folio, message: 'Devolución sincronizada y stock reintegrado en Maestro' }));
      } catch(e) {
        console.error('Error en /api/sync-return:', e);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 4.3 SINCRONIZACIÓN DE AUDITORÍA DE INVENTARIO (CONTEO FÍSICO Y SANEAMIENTO DE NEGATIVOS)
  if (url === '/api/sync-audit') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const audit = JSON.parse(body);
        const folio = audit.folio || ('AUD-' + Math.floor(100000 + Math.random() * 900000));
        audit.folio = folio;
        const sourceCaja = audit.caja || audit.terminal || 'AUDITORÍA';
        const usuario = audit.user || audit.usuario || 'ADMINISTRADOR';
        const auditDate = audit.date || new Date().toISOString();
        const syncUid = String(audit.eventUid || `${sourceCaja}_${folio}`);
        audit.syncUid = syncUid;
        audit.date = auditDate;

        const { data } = readMasterJSON();

        let prodsList = [];
        if (Array.isArray(data)) prodsList = data;
        else if (data.products) prodsList = data.products;
        else if (data.collections && data.collections.products) prodsList = data.collections.products;

        const auditItems = audit.items || [];
        let updatedCount = 0;

        if (!data.kardex) data.kardex = [];
        const alreadyInKardex = data.kardex.some(k =>
          k && ((k.syncUid && String(k.syncUid) === syncUid) || (k.folio === folio && String(k.caja || '').toUpperCase() === String(sourceCaja).toUpperCase()))
        );

        const isSaneamiento = String(audit.mode || '').toUpperCase().includes('SANEAMIENTO') || String(folio).toUpperCase().startsWith('SANEAMIENTO');

        auditItems.forEach(item => {
          const prod = findProductInMasterList(prodsList, item);

          if (prod) {
            const oldStock = Number(prod.stock) || 0;
            const newStock = Number(item.countedQty !== undefined ? item.countedQty : (item.counted !== undefined ? item.counted : item.stock));
            const diff = newStock - oldStock;
            if (!alreadyInKardex) {
              prod.stock = newStock;
              markProductTouchedRemotely(prod.sku, newStock);
            }
            item.oldStock = oldStock;
            item.resultingStock = prod.stock;
            updatedCount++;

            if (!alreadyInKardex && diff !== 0) {
              const cost = Number(prod.cost) || 0;
              const price = Number(prod.price) || 0;
              data.kardex.push({
                syncUid,
                fecha: auditDate,
                sku: prod.sku,
                productName: isSaneamiento
                  ? `${prod.name} (SANEAMIENTO NEGATIVO → 0)`
                  : `${prod.name} (${diff > 0 ? 'ALTA' : 'BAJA'} POR AUDITORÍA)`,
                tipo: diff > 0 ? 'ENTRADA' : 'MERMA',
                detalles: isSaneamiento
                  ? `SANEAMIENTO DE STOCK NEGATIVO A 0 DESDE ${sourceCaja} - FOLIO #${folio}`
                  : `AJUSTE CONTEO FÍSICO (${audit.mode || 'PARCIAL'}) DESDE ${sourceCaja} - FOLIO #${folio}`,
                cantidad: Math.abs(diff),
                costo: cost,
                costoUnitario: cost,
                precio: price,
                precioVenta: price,
                total: Math.abs(diff) * cost,
                folio: folio,
                usuario: usuario,
                caja: sourceCaja,
                stockAnterior: oldStock,
                stockNuevo: newStock,
                proveedor: isSaneamiento
                  ? 'CORRECCIÓN HISTÓRICA DE INVENTARIO'
                  : String(prod.supplier || prod.proveedor || prod.supplier_id || 'AJUSTE FÍSICO AUDITORÍA')
              });
            }
          }
        });

        saveMasterJSON(data);

        if (!alreadyInKardex) {
          broadcastSyncEvent('AUDIT', audit, folio, sourceCaja);
          console.log(`📋 [SYNC 3008] Auditoría #${folio} (${syncUid}) aplicada en Maestro (${updatedCount} productos ajustados desde ${sourceCaja}).`);
        } else {
          console.log(`📋 [SYNC 3008] Auditoría #${folio} (${syncUid}) ya existía (idempotente). Confirmada.`);
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, folio, syncUid, updatedCount, message: 'Auditoría sincronizada y stock ajustado en Maestro' }));
      } catch(e) {
        console.error('Error en /api/sync-audit:', e);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

    // ==========================================
  // ENDPOINT: PROBAR CONEXIÓN TERMINAL CLIP PINPAD
  // ==========================================
  if (url === '/api/clip/test-connection' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', async () => {
      try {
        const { apiKey, serialNumber } = JSON.parse(body || '{}');
        const key = (apiKey || '').trim();
        const serial = (serialNumber || '').trim();

        if (!key) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({
            success: false,
            statusCode: 400,
            message: '⚠️ Falta ingresar la API Key de Clip en Configuración.'
          }));
        }

        const https = require('https');
        const checkDevice = () => new Promise((resolve) => {
          const start = Date.now();
          const req = https.request({
            hostname: 'api-gw.payclip.com',
            port: 443,
            path: '/f2f/pinpad/v1/devices/status',
            method: 'GET',
            headers: {
              'Accept': 'application/json',
              'x-api-key': key
            },
            timeout: 3500
          }, (res) => {
            let data = '';
            res.on('data', d => data += d);
            res.on('end', () => {
              resolve({
                durationMs: Date.now() - start,
                statusCode: res.statusCode,
                data
              });
            });
          });
          req.on('error', err => resolve({ statusCode: 500, error: err.message, durationMs: Date.now() - start }));
          req.on('timeout', () => {
            req.destroy();
            resolve({ statusCode: 504, error: 'Tiempo de espera agotado (3.5s)', durationMs: 3500 });
          });
          req.end();
        });

        const diag = await checkDevice();
        console.log(`🔍 [CLIP TEST-CONN] Status: ${diag.statusCode} (${diag.durationMs}ms) - ${diag.data || diag.error}`);

        let explanation = '';
        let isReady = false;

        if (diag.statusCode === 200 || diag.statusCode === 201) {
          isReady = true;
          explanation = `¡Conexión Exitosa con Clip!\n\nLa terminal PinPad S/N ${serial || 'activa'} está vinculada, en línea y lista para recibir órdenes automáticas de cobro en modo nube.`;
        } else if (diag.statusCode === 403 || diag.statusCode === 401) {
          explanation = `Respuesta de Clip (${diag.statusCode} No Autorizado / Forbidden):\n\n` +
            `Tu API Key es válida, pero tu cuenta de Clip o la terminal física (S/N: ${serial || 'No especificado'}) aún no están habilitadas por Clip para el servicio PinPad en Nube.\n\n` +
            `👉 ¿Cómo activarlo en Clip?\n` +
            `Envía un correo a sdk@payclip.com con tu correo registrado en Clip y el Número de Serie (${serial}) solicitando la instalación de la app Clip PinPad.\n\n` +
            `💡 Mientras tanto (Cobro Inmediato):\n` +
            `Selecciona 'MODO DIRECTO / MANUAL': Puedes cobrar al instante digitando el total en tu maquinita Clip y presionando F12 en Nexus POS sin ningún retraso.`;
        } else {
          explanation = `Clip respondió código ${diag.statusCode}: ${diag.data || diag.error || 'Error de conexión'}.`;
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: isReady,
          statusCode: diag.statusCode,
          durationMs: diag.durationMs,
          message: explanation,
          raw: diag.data
        }));
      } catch (err) {
        console.error('Error en /api/clip/test-connection:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // ==========================================
  // ENDPOINT: PROXY OFICIAL TERMINAL CLIP (PINPAD API)
  // ==========================================
  if (url === '/api/clip/payment' && req.method === 'POST') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', async () => {
      try {
        const { apiKey, serialNumber, amount, reference } = JSON.parse(body || '{}');
        const numAmount = parseFloat(amount) || 0;
        console.log(`💳 [CLIP] Solicitud de cobro rápido: ${numAmount} | Serial: ${serialNumber}`);

        if (!apiKey) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ success: false, error: 'Falta API Key de Clip' }));
        }

        const payload = JSON.stringify({
          amount: numAmount,
          reference: reference || ('NEXUS-' + Date.now().toString().slice(-6)),
          serial_number_pos: String(serialNumber || '').trim()
        });

        const https = require('https');

        const sendToClip = () => new Promise((resolve) => {
          const start = Date.now();
          const clipReq = https.request({
            hostname: 'api.payclip.io',
            port: 443,
            path: '/f2f/pinpad/v1/payment',
            method: 'POST',
            headers: {
              'x-api-key': apiKey.trim(),
              'Content-Type': 'application/json',
              'Accept': 'application/json',
              'Content-Length': Buffer.byteLength(payload)
            },
            timeout: 3000
          }, (clipRes) => {
            let resData = '';
            clipRes.on('data', d => resData += d.toString());
            clipRes.on('end', () => {
              resolve({ statusCode: clipRes.statusCode, data: resData, durationMs: Date.now() - start });
            });
          });

          clipReq.on('error', (err) => {
            resolve({ statusCode: 500, error: err.message, durationMs: Date.now() - start });
          });

          clipReq.on('timeout', () => {
            clipReq.destroy();
            resolve({ statusCode: 504, error: 'Timeout Clip (3s)', durationMs: 3000 });
          });

          clipReq.write(payload);
          clipReq.end();
        });

        const result = await sendToClip();
        console.log(`💳 [CLIP api.payclip.io] Status ${result.statusCode} (${result.durationMs}ms): ${result.data || result.error}`);

        let parsed = null;
        try { parsed = JSON.parse(result.data); } catch(e) {}

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          success: result.statusCode === 200 || result.statusCode === 201,
          statusCode: result.statusCode,
          durationMs: result.durationMs,
          response: parsed,
          raw: result.data || result.error
        }));
      } catch (err) {
        console.error('Error procesando pago Clip:', err);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: err.message }));
      }
    });
    return;
  }

  // 0. HEALTH CHECK / PING ENDPOINT
  if (url === '/api/ping' || url === '/ping' || url === '/api/health' || url === '/health') {
    const { data: masterData } = readMasterJSON();
    const prodsCount = getMasterProducts().length;
    const ticketsCount = Array.isArray(masterData && masterData.tickets) ? masterData.tickets.length : 0;
    const detectedIps = getLocalIpv4Details().map(i => i.address);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({
      status: 'ONLINE',
      role: 'MASTER',
      hostname: os.hostname(),
      mdnsHost: 'nexuspos.local',
      serverEpoch,
      serverTime: Date.now(),
      latestEventId: syncEventCounter,
      productsCount: prodsCount,
      ticketsCount: ticketsCount,
      hasMasterData: prodsCount > 0 || ticketsCount > 0,
      ips: detectedIps,
      primaryIp: detectedIps[0] ? (detectedIps[0] + ':3008') : '127.0.0.1:3008',
      message: 'Servidor Principal NEXUS 3008 activo y respondiendo'
    }));
  }

  // 0.1 DESCUBRIMIENTO AUTOMÁTICO DE CAJA 1 EN LA RED LOCAL (UDP :3009 + DNS + BARRIDO TCP NATIVO)
  if (url === '/api/discover-master') {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const hintHost = parsedUrl.searchParams.get('hintHost') || '';
    const hintIp = parsedUrl.searchParams.get('hintIp') || '';
    discoverMasterOnLanNode(hintHost, hintIp)
      .then(result => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(result));
      })
      .catch(err => {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ found: false, message: err.message }));
      });
    return;
  }

  // 0.2 HISTORIAL REMOTO (VENTAS, KÁRDEX Y COMPRAS DE CELULAR Y CAJAS 2 A 10) PARA RECONCILIACIÓN EN CAJA 1
  if (url === '/api/get-remote-history') {
    try {
      const { data } = readMasterJSON();
      const isRemoteCaja = (cajaVal) => {
        const c = String(cajaVal || '').trim().toUpperCase();
        if (!c) return false;
        return !c.includes('PRINCIPAL') && c !== 'CAJA 1';
      };

      const remoteTickets = (Array.isArray(data.tickets) ? data.tickets : []).filter(t => t && isRemoteCaja(t.caja || t.origen));
      const remoteKardex = (Array.isArray(data.kardex) ? data.kardex : []).filter(k => k && isRemoteCaja(k.caja));
      const remoteCompras = (Array.isArray(data.compras) ? data.compras : []).filter(c => c && isRemoteCaja(c.caja));

      res.writeHead(200, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({
        success: true,
        serverEpoch,
        latestEventId: syncEventCounter,
        tickets: remoteTickets,
        kardex: remoteKardex,
        compras: remoteCompras
      }));
    } catch (err) {
      res.writeHead(500, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ success: false, error: err.message }));
    }
  }

  // 1.1 ALIAS PARA PRODUCTOS
  if (url === '/api/products') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    const prods = getMasterProducts();
    console.log(`📱 [SYNC 3008] Celular solicitó productos -> Enviando ${prods.length} productos.`);
    return res.end(JSON.stringify(prods));
  }

  // 3.1 ALIAS PARA EVENTOS DE VENTA MÓVIL
  if (url === '/api/sync-event') {
    let body = '';
    req.on('data', chunk => body += chunk.toString());
    req.on('end', () => {
      try {
        const event = JSON.parse(body);
        if (event.type === 'SALE') {
          const sale = event;
          const folio = sale.folio || ('VTA-MOV-' + Math.floor(100000 + Math.random() * 900000));
          sale.folio = folio;
          const saleCaja = sale.caja || 'MOVIL_ANDROID';
          const saleDay = String(sale.date || new Date().toISOString()).slice(0, 10);
          const syncUid = String(sale.eventUid || sale.id || `${saleCaja}_${folio}_${saleDay}`);

          const { data } = readMasterJSON();
          let prodsList = [];
          if (Array.isArray(data)) prodsList = data;
          else if (data.products) prodsList = data.products;
          else if (data.collections && data.collections.products) prodsList = data.collections.products;

          if (!data.kardex) data.kardex = [];
          if (!data.tickets) data.tickets = [];

          const alreadyInKardex = data.kardex.some(k => k && (k.syncUid === syncUid || (k.folio === folio && String(k.fecha || '').slice(0, 10) === saleDay)));
          if (!alreadyInKardex) {
            (sale.items || []).forEach(it => {
              const p = findProductInMasterList(prodsList, { sku: it.code || it.sku, name: it.name });
              const qty = Number(it.quantity || it.cartQty || it.qty || 1);
              const oldStock = p ? (Number(p.stock) || 0) : 0;
              const newStock = oldStock - qty;
              if (p) {
                p.stock = newStock;
                it.resultingStock = p.stock;
                markProductTouchedRemotely(p.sku, newStock);
              }
              data.kardex.push({
                syncUid,
                fecha: sale.date || new Date().toISOString(),
                sku: p ? p.sku : (it.code || it.sku || 'N/A'),
                productName: p ? p.name : (it.name || 'PRODUCTO MÓVIL'),
                tipo: 'SALIDA',
                detalles: `VENTA MÓVIL EN ${saleCaja} (FOLIO #${folio})`,
                cantidad: qty,
                folio: String(folio).startsWith('VTA-') ? folio : `VTA-${folio}`,
                usuario: sale.cajero || 'CAJERO MÓVIL',
                caja: saleCaja,
                stockAnterior: oldStock,
                stockNuevo: newStock,
                precio: Number(it.price || (p ? p.price : 0)),
                precioVenta: Number(it.price || (p ? p.price : 0)),
                total: Number(it.price || (p ? p.price : 0)) * qty,
                proveedor: p ? String(p.supplier || p.supplier_id || 'VENTA MÓVIL') : 'VENTA MÓVIL'
              });
            });

            data.tickets.push({
              id: sale.id || syncUid,
              folio: folio,
              date: sale.date || new Date().toISOString(),
              total: sale.total,
              paymentMethod: sale.paymentMethod || 'EFECTIVO',
              items: sale.items,
              clientName: sale.clientName || 'PUBLICO GENERAL',
              caja: saleCaja,
              cajero: sale.cajero || 'CAJERO MÓVIL',
              synced: true,
              stockReconciled: true
            });

            broadcastSyncEvent('SALE', sale, folio, saleCaja);
          }

          saveMasterJSON(data);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          return res.end(JSON.stringify({ success: true, folio, syncUid }));
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true }));
      } catch (e) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, error: e.message }));
      }
    });
    return;
  }

  // 5. OBTENER EVENTOS PENDIENTES PARA EL PUNTO DE VENTA PC Y MÓVILES (MULTI-TERMINAL)
  if (url === '/api/get-pending-mobile-sync') {
    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const sinceId = parseInt(parsedUrl.searchParams.get('since') || '0', 10);
    const excludeCaja = (parsedUrl.searchParams.get('excludeCaja') || '').trim().toUpperCase();

    let events = [];
    if (sinceId > 0 && sinceId <= syncEventCounter) {
      events = recentSyncEvents.filter(e => e.id > sinceId);
    } else if (sinceId > syncEventCounter) {
      // El cliente tenía un cursor mayor al actual (ej. migración o limpieza de bitácora) -> devolver últimos 300 eventos para resincronizar sin bloqueo
      events = recentSyncEvents.slice(-300);
    } else {
      events = recentSyncEvents.slice(-300);
    }

    if (excludeCaja) {
      events = events.filter(e => String(e.sourceCaja || '').trim().toUpperCase() !== excludeCaja);
    }

    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Access-Control-Expose-Headers': 'X-Nexus-Epoch, X-Nexus-Latest-Id',
      'X-Nexus-Epoch': serverEpoch,
      'X-Nexus-Latest-Id': String(syncEventCounter)
    });
    return res.end(JSON.stringify(events));
  }

  // 6. SERVIR APLICACIÓN MÓVIL WEB (caja_movil_app/dist) PARA CUALQUIER CELULAR O TABLET
  const candidateDistDirs = [
    path.join(__dirname, 'caja_movil_app', 'dist'),
    path.join('C:', 'Users', 'JOSUE', 'Desktop', 'NEXUS_POS_ENTERPRISE', 'caja_movil_app', 'dist'),
    path.join(__dirname, '..', 'caja_movil_app', 'dist'),
    path.join(process.resourcesPath || '', 'caja_movil_app', 'dist')
  ];
  let distDir = candidateDistDirs.find(d => fs.existsSync(d) && fs.existsSync(path.join(d, 'index.html'))) || candidateDistDirs[0];
  let filePath = path.join(distDir, url === '/' ? 'index.html' : url);
  if (fs.existsSync(filePath) && fs.statSync(filePath).isFile()) {
    const ext = path.extname(filePath).toLowerCase();
    const mimeTypes = {
      '.html': 'text/html',
      '.js': 'application/javascript',
      '.css': 'text/css',
      '.json': 'application/json',
      '.png': 'image/png',
      '.jpg': 'image/jpeg',
      '.svg': 'image/svg+xml',
      '.ico': 'image/x-icon'
    };
    const contentType = mimeTypes[ext] || 'application/octet-stream';
    res.writeHead(200, { 'Content-Type': contentType });
    return fs.createReadStream(filePath).pipe(res);
  }

  // Fallback Single Page Application (SPA) para rutas de la app móvil
  const indexFallback = path.join(distDir, 'index.html');
  if (fs.existsSync(indexFallback)) {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return fs.createReadStream(indexFallback).pipe(res);
  }

  res.writeHead(404, { 'Content-Type': 'application/json' });
  res.end(JSON.stringify({ error: 'Endpoint no encontrado' }));
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`⚠️ Puerto ${PORT} ya está en uso por otra instancia. Servidor de sincronización ya activo.`);
  } else {
    console.error(`Error en servidor puerto ${PORT}:`, err);
  }
});

server.on('error', (err) => {
  if (err.code === 'EADDRINUSE') {
    console.log(`ℹ️ [SYNC 3008] El puerto ${PORT} ya está ocupado por otra instancia activa.`);
  } else {
    console.warn(`⚠️ [SYNC 3008] Error en servidor HTTP principal:`, err.message);
  }
});

server.listen(PORT, '0.0.0.0', () => {
  const interfaces = os.networkInterfaces();
  console.log("==========================================================");
  console.log(`🚀 SERVIDOR DE SINCRONIZACIÓN MÓVIL ACTIVO EN PUERTO ${PORT}`);
  console.log(`📡 DIRECCIONES IP DISPONIBLES PARA TU CELULAR / APP MÓVIL:`);
  for (const devName in interfaces) {
    const iface = interfaces[devName];
    if (iface) {
      for (const alias of iface) {
        if (alias.family === 'IPv4' && !alias.internal) {
          console.log(`   👉 http://${alias.address}:${PORT} (y puerto 3000)`);
        }
      }
    }
  }
  console.log("==========================================================");
});

// Listener secundario en puerto 3000 para compatibilidad universal con versiones anteriores
try {
  const server3000 = http.createServer((req, res) => {
    // Reenviar directamente al manejador del servidor principal
    server.emit('request', req, res);
  });
  server3000.listen(3000, '0.0.0.0', () => {
    console.log(`✅ COMPATIBILIDAD ACTIVA: Servidor escuchando también en puerto 3000 para versiones anteriores.`);
  });
  server3000.on('error', (err) => {
    console.warn(`⚠️ Puerto 3000 no disponible (${err.message}). El puerto 3008 sigue activo.`);
  });
} catch(e) {
  console.warn('Error inicializando puerto 3000:', e);
}
